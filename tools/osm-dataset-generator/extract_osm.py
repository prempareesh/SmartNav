#!/usr/bin/env python3
"""
SmartNav (Argus.AI) — Offline OpenStreetMap Regional Dataset Generator
Generates compressed JSON (.json.gz), SQLite + R*Tree (.sqlite), and verified manifests
for Offline Spatial Awareness from:
  1. Geofabrik Shapefile ZIP archives (e.g., southern-zone-latest-free.shp.zip)
  2. Raw OpenStreetMap XML (.osm / .osm.gz) with nodes, ways, relations & mapped entrances
  3. Built-in zero-external-dependency stdlib only (Python 3.9+ with sqlite3 R*Tree)

Supports clipping into regional packages (e.g., Nellore AP, Andhra Pradesh, Tamil Nadu),
deduplicating overlapping point/polygon entries, preferring mapped entrances where available
in OSM XML/relations, enforcing strict ODbL attribution, and producing SHA-256 checksums.
"""

import argparse
import gzip
import hashlib
import json
import math
import os
import sqlite3
import struct
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone

OSM_ATTRIBUTION = "Data © OpenStreetMap contributors (ODbL)"
DATASET_SCHEMA_VERSION = 1

# Exact 14 supported accessibility categories
SUPPORTED_CATEGORIES = {
    "school",
    "college_university",
    "hospital",
    "clinic",
    "pharmacy",
    "bus_stop",
    "railway_station",
    "police_station",
    "fire_station",
    "bank_atm",
    "pedestrian_crossing",
    "railway_crossing",
    "traffic_signal",
    "public_toilet",
}

# Regional extract definitions (strictly real bounding boxes; polygon boundary files can refine if supplied)
REGION_PRESETS = {
    "nellore-ap-in": {
        "regionId": "nellore-ap-in",
        "regionName": "Nellore District, Andhra Pradesh, India",
        "bounds": {"minLat": 13.70, "maxLat": 15.10, "minLon": 79.35, "maxLon": 80.25},
    },
    "andhra-pradesh-in": {
        "regionId": "andhra-pradesh-in",
        "regionName": "Andhra Pradesh, India",
        "bounds": {"minLat": 12.60, "maxLat": 19.20, "minLon": 76.75, "maxLon": 84.85},
    },
    "tamil-nadu-in": {
        "regionId": "tamil-nadu-in",
        "regionName": "Tamil Nadu, India",
        "bounds": {"minLat": 8.05, "maxLat": 13.60, "minLon": 76.20, "maxLon": 80.38},
    },
    "telangana-in": {
        "regionId": "telangana-in",
        "regionName": "Telangana, India",
        "bounds": {"minLat": 15.80, "maxLat": 19.95, "minLon": 77.20, "maxLon": 81.35},
    },
    "karnataka-in": {
        "regionId": "karnataka-in",
        "regionName": "Karnataka, India",
        "bounds": {"minLat": 11.55, "maxLat": 18.48, "minLon": 74.05, "maxLon": 78.60},
    },
    "kerala-in": {
        "regionId": "kerala-in",
        "regionName": "Kerala, India",
        "bounds": {"minLat": 8.28, "maxLat": 12.80, "minLon": 74.85, "maxLon": 77.42},
    },
}

# Map Geofabrik shapefile fclass values -> (category, subcategory)
GEOFABRIK_FCLASS_MAP = {
    "school": ("school", "school"),
    "kindergarten": ("school", "kindergarten"),
    "college": ("college_university", "college"),
    "university": ("college_university", "university"),
    "hospital": ("hospital", "hospital"),
    "clinic": ("clinic", "clinic"),
    "doctors": ("clinic", "doctors"),
    "pharmacy": ("pharmacy", "pharmacy"),
    "chemist": ("pharmacy", "pharmacy"),
    "bus_stop": ("bus_stop", "bus_stop"),
    "bus_station": ("bus_stop", "bus_station"),
    "railway_station": ("railway_station", "station"),
    "railway_halt": ("railway_station", "halt"),
    "station": ("railway_station", "station"),
    "police": ("police_station", "police"),
    "fire_station": ("fire_station", "fire_station"),
    "bank": ("bank_atm", "bank"),
    "atm": ("bank_atm", "atm"),
    "pedestrian_crossing": ("pedestrian_crossing", "crossing"),
    "crossing": ("pedestrian_crossing", "crossing"),
    "traffic_signals": ("traffic_signal", "traffic_signals"),
    "railway_crossing": ("railway_crossing", "railway_crossing"),
    "level_crossing": ("railway_crossing", "level_crossing"),
    "toilet": ("public_toilet", "toilets"),
    "toilets": ("public_toilet", "toilets"),
}


def map_osm_tags_to_category(tags):
    """Maps raw OpenStreetMap tag dict to one of the 14 supported categories or None."""
    if not tags:
        return None
    amenity = (tags.get("amenity") or "").strip().lower()
    highway = (tags.get("highway") or "").strip().lower()
    railway = (tags.get("railway") or "").strip().lower()
    healthcare = (tags.get("healthcare") or "").strip().lower()
    pub = (tags.get("public_transport") or "").strip().lower()

    if amenity == "school":
        return ("school", "school")
    if amenity in ("college", "university"):
        return ("college_university", amenity)
    if amenity == "hospital" or healthcare == "hospital":
        return ("hospital", "hospital")
    if amenity in ("clinic", "doctors") or healthcare in ("clinic", "doctor"):
        return ("clinic", amenity or healthcare)
    if amenity == "pharmacy" or healthcare == "pharmacy":
        return ("pharmacy", "pharmacy")
    if highway == "bus_stop" or amenity == "bus_station" or (pub in ("platform", "stop_position") and tags.get("bus") == "yes"):
        return ("bus_stop", amenity or highway or "bus_stop")
    if railway in ("station", "halt"):
        return ("railway_station", railway)
    if amenity == "police":
        return ("police_station", "police")
    if amenity == "fire_station":
        return ("fire_station", "fire_station")
    if amenity in ("bank", "atm"):
        return ("bank_atm", amenity)
    if railway in ("level_crossing", "crossing"):
        return ("railway_crossing", railway)
    if highway == "crossing" or (tags.get("crossing") and not railway):
        return ("pedestrian_crossing", "crossing")
    if highway == "traffic_signals":
        return ("traffic_signal", "traffic_signals")
    if amenity == "toilets":
        return ("public_toilet", "toilets")
    return None


def haversine_m(lat1, lon1, lat2, lon2):
    r = 6371008.8
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def in_bounds(lat, lon, bounds):
    return (
        bounds["minLat"] <= lat <= bounds["maxLat"]
        and bounds["minLon"] <= lon <= bounds["maxLon"]
    )


def _dbf_records(dbf_file):
    """Pure-Python DBF reader yielding attribute dicts row-by-row sequentially (stream-safe for ZipExtFile)."""
    header = dbf_file.read(32)
    if len(header) < 32:
        return
    num_records, header_len, record_len = struct.unpack("<IHH", header[4:12])
    fields = []
    pos = 32
    while pos < header_len:
        b0 = dbf_file.read(1)
        pos += 1
        if not b0 or b0[0] == 0x0D:
            break
        rest = dbf_file.read(31)
        pos += len(rest)
        if len(rest) < 31:
            break
        chunk = b0 + rest
        name = chunk[:11].split(b"\x00", 1)[0].decode("ascii", "ignore").strip()
        ftype = chr(chunk[11])
        flen = chunk[16]
        fields.append((name, ftype, flen))

    rem = header_len - pos
    if rem > 0:
        dbf_file.read(rem)

    for _ in range(num_records):
        rec = dbf_file.read(record_len)
        if len(rec) < record_len:
            break
        if rec[0] == 0x2A:  # deleted row
            yield None
            continue
        fpos = 1
        row = {}
        for name, _ftype, flen in fields:
            raw = rec[fpos:fpos + flen]
            fpos += flen
            row[name] = raw.decode("utf-8", "replace").strip()
        yield row


def _polygon_representative_point(body):
    """Computes outer ring centroid or bounding-box center from an ESRI Polygon record."""
    if len(body) < 44:
        return None
    xmin, ymin, xmax, ymax = struct.unpack("<dddd", body[4:36])
    num_parts, num_points = struct.unpack("<II", body[36:44])
    if num_points <= 0 or num_parts <= 0:
        return ((ymin + ymax) * 0.5, (xmin + xmax) * 0.5)
    parts_end = 44 + 4 * num_parts
    pts_end = parts_end + 16 * num_points
    if len(body) < pts_end:
        return ((ymin + ymax) * 0.5, (xmin + xmax) * 0.5)
    first_part_start = struct.unpack("<I", body[44:48])[0]
    ring_end = struct.unpack("<I", body[48:52])[0] if num_parts > 1 else num_points
    ring_count = max(0, min(num_points, ring_end) - first_part_start)
    if ring_count < 3:
        return ((ymin + ymax) * 0.5, (xmin + xmax) * 0.5)

    xs = []
    ys = []
    base = parts_end + first_part_start * 16
    for i in range(ring_count):
        x, y = struct.unpack("<dd", body[base + i * 16:base + (i + 1) * 16])
        xs.append(x)
        ys.append(y)

    area2 = 0.0
    cx = 0.0
    cy = 0.0
    for i in range(ring_count - 1):
        cross = xs[i] * ys[i + 1] - xs[i + 1] * ys[i]
        area2 += cross
        cx += (xs[i] + xs[i + 1]) * cross
        cy += (ys[i] + ys[i + 1]) * cross
    if abs(area2) > 1e-12:
        lon_c = cx / (3.0 * area2)
        lat_c = cy / (3.0 * area2)
        if ymin <= lat_c <= ymax and xmin <= lon_c <= xmax:
            return (lat_c, lon_c)
    return ((ymin + ymax) * 0.5, (xmin + xmax) * 0.5)


def _shp_points(shp_file):
    """Pure-Python SHP reader yielding (lat, lon, point_source) sequentially."""
    hdr = shp_file.read(100)
    if len(hdr) < 100:
        return
    while True:
        rec_hdr = shp_file.read(8)
        if len(rec_hdr) < 8:
            break
        _rec_num, content_words = struct.unpack(">II", rec_hdr)
        body = shp_file.read(content_words * 2)
        if len(body) < 4:
            break
        stype = struct.unpack("<i", body[:4])[0]
        if stype in (1, 11, 21) and len(body) >= 20:
            x, y = struct.unpack("<dd", body[4:20])
            yield (y, x, "mapped_point")
        elif stype in (5, 15, 25):
            pt = _polygon_representative_point(body)
            if pt:
                yield (pt[0], pt[1], "polygon_centroid")
            else:
                yield None
        else:
            yield None


def extract_from_shp_zip(zip_path, filter_bounds, version, updated_at):
    """Extracts supported landmarks cleanly from Geofabrik's .shp.zip layers."""
    target_prefixes = (
        "gis_osm_pois_free_1",
        "gis_osm_pois_a_free_1",
        "gis_osm_transport_free_1",
        "gis_osm_transport_a_free_1",
        "gis_osm_traffic_free_1",
        "gis_osm_traffic_a_free_1",
    )
    records = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        for prefix in target_prefixes:
            shp_name = f"{prefix}.shp"
            dbf_name = f"{prefix}.dbf"
            if shp_name not in names or dbf_name not in names:
                continue
            with zf.open(shp_name, "r") as shpf, zf.open(dbf_name, "r") as dbff:
                for pt, attrs in zip(_shp_points(shpf), _dbf_records(dbff)):
                    if pt is None or attrs is None:
                        continue
                    lat, lon, src = pt
                    if not in_bounds(lat, lon, filter_bounds):
                        continue
                    fclass = (attrs.get("fclass") or "").strip().lower()
                    mapped = GEOFABRIK_FCLASS_MAP.get(fclass)
                    if not mapped:
                        continue
                    category, subcategory = mapped
                    osm_id = str(attrs.get("osm_id") or "").strip()
                    name = (attrs.get("name") or "").strip()
                    records.append({
                        "id": f"osm:{osm_id}" if osm_id else f"shp:{prefix}:{len(records)}",
                        "name": name,
                        "category": category,
                        "subcategory": subcategory,
                        "lat": round(lat, 6),
                        "lon": round(lon, 6),
                        "updated_at": updated_at,
                        "point_source": src,
                    })
    return records


def extract_from_osm_xml(xml_path, filter_bounds, updated_at):
    """
    Extracts landmarks from raw .osm or .osm.gz XML handling nodes, ways, and relations,
    and preferring mapped entrance nodes when present on large facilities/buildings.
    """
    opener = gzip.open if xml_path.endswith(".gz") else open
    nodes = {}          # node_id -> (lat, lon, tags)
    entrance_nodes = {} # node_id -> (lat, lon)
    way_refs = {}       # way_id -> (refs, tags)
    records = []

    with opener(xml_path, "rb") as f:
        root = ET.parse(f).getroot()

    for elem in root:
        if elem.tag == "node":
            nid = elem.attrib["id"]
            lat = float(elem.attrib["lat"])
            lon = float(elem.attrib["lon"])
            tags = {c.attrib["k"]: c.attrib["v"] for c in elem if c.tag == "tag"}
            nodes[nid] = (lat, lon, tags)
            if tags.get("entrance") in ("yes", "main", "public", "service") or tags.get("barrier") == "gate":
                entrance_nodes[nid] = (lat, lon)
            mapped = map_osm_tags_to_category(tags)
            if mapped and in_bounds(lat, lon, filter_bounds):
                cat, sub = mapped
                records.append({
                    "id": f"node/{nid}",
                    "name": tags.get("name", "").strip(),
                    "category": cat,
                    "subcategory": sub,
                    "lat": round(lat, 6),
                    "lon": round(lon, 6),
                    "updated_at": updated_at,
                    "point_source": "mapped_point",
                })

        elif elem.tag == "way":
            wid = elem.attrib["id"]
            refs = [c.attrib["ref"] for c in elem if c.tag == "nd"]
            tags = {c.attrib["k"]: c.attrib["v"] for c in elem if c.tag == "tag"}
            way_refs[wid] = (refs, tags)
            mapped = map_osm_tags_to_category(tags)
            if mapped:
                cat, sub = mapped
                # Prefer an explicitly mapped entrance node along the facility perimeter
                chosen = None
                src = "way_centroid"
                for ref in refs:
                    if ref in entrance_nodes:
                        chosen = entrance_nodes[ref]
                        src = "mapped_entrance"
                        break
                if chosen is None:
                    pts = [nodes[r][:2] for r in refs if r in nodes]
                    if pts:
                        chosen = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
                if chosen and in_bounds(chosen[0], chosen[1], filter_bounds):
                    records.append({
                        "id": f"way/{wid}",
                        "name": tags.get("name", "").strip(),
                        "category": cat,
                        "subcategory": sub,
                        "lat": round(chosen[0], 6),
                        "lon": round(chosen[1], 6),
                        "updated_at": updated_at,
                        "point_source": src,
                    })

        elif elem.tag == "relation":
            rid = elem.attrib["id"]
            tags = {c.attrib["k"]: c.attrib["v"] for c in elem if c.tag == "tag"}
            mapped = map_osm_tags_to_category(tags)
            if mapped:
                cat, sub = mapped
                chosen = None
                src = "relation_centroid"
                member_pts = []
                for mem in elem:
                    if mem.tag != "member":
                        continue
                    mtype = mem.attrib.get("type")
                    mref = mem.attrib.get("ref")
                    role = (mem.attrib.get("role") or "").lower()
                    if mtype == "node" and mref in nodes:
                        if role == "entrance" or mref in entrance_nodes:
                            chosen = nodes[mref][:2]
                            src = "mapped_entrance"
                            break
                        member_pts.append(nodes[mref][:2])
                    elif mtype == "way" and mref in way_refs:
                        w_refs, _ = way_refs[mref]
                        for r in w_refs:
                            if r in entrance_nodes:
                                chosen = entrance_nodes[r]
                                src = "mapped_entrance"
                                break
                            if r in nodes:
                                member_pts.append(nodes[r][:2])
                        if chosen:
                            break
                if chosen is None and member_pts:
                    chosen = (sum(p[0] for p in member_pts) / len(member_pts), sum(p[1] for p in member_pts) / len(member_pts))
                if chosen and in_bounds(chosen[0], chosen[1], filter_bounds):
                    records.append({
                        "id": f"relation/{rid}",
                        "name": tags.get("name", "").strip(),
                        "category": cat,
                        "subcategory": sub,
                        "lat": round(chosen[0], 6),
                        "lon": round(chosen[1], 6),
                        "updated_at": updated_at,
                        "point_source": src,
                    })
    return records


def deduplicate_landmarks(records, grid_deg=0.00025):
    """
    Removes duplicate same-category landmarks mapped twice (e.g. both node + polygon centroid)
    within ~25m using an O(N) spatial hash bucket lookup, preferring mapped_entrance > mapped_point > centroid.
    """
    priority_rank = {"mapped_entrance": 0, "mapped_point": 1, "way_centroid": 2, "relation_centroid": 3, "polygon_centroid": 4}
    sorted_recs = sorted(records, key=lambda r: (priority_rank.get(r.get("point_source"), 9), 0 if r.get("name") else 1))
    buckets = {}
    deduped = []

    for rec in sorted_recs:
        gx = int(math.floor(rec["lon"] / grid_deg))
        gy = int(math.floor(rec["lat"] / grid_deg))
        cat = rec["category"]
        name_norm = rec["name"].lower()
        is_dup = False

        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for existing in buckets.get((cat, gx + dx, gy + dy), ()):
                    same_name = (not name_norm and not existing["_name_norm"]) or (name_norm and name_norm == existing["_name_norm"])
                    dist = haversine_m(rec["lat"], rec["lon"], existing["lat"], existing["lon"])
                    if (same_name and dist <= 60.0) or dist <= 18.0:
                        is_dup = True
                        break
                if is_dup:
                    break
            if is_dup:
                break

        if not is_dup:
            item = dict(rec)
            item["_name_norm"] = name_norm
            buckets.setdefault((cat, gx, gy), []).append(item)
            deduped.append(rec)

    return deduped


def write_sqlite_rtree(sqlite_path, landmarks, region_id, version):
    """Builds a compact SQLite database with an R*Tree spatial virtual table atomically."""
    tmp_path = sqlite_path + ".tmp"
    if os.path.exists(tmp_path):
        os.unlink(tmp_path)
    conn = sqlite3.connect(tmp_path)
    try:
        conn.execute("PRAGMA journal_mode=OFF")
        conn.execute("PRAGMA synchronous=OFF")
        conn.execute("""
            CREATE TABLE landmarks (
                rowid_key INTEGER PRIMARY KEY,
                id TEXT NOT NULL,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                subcategory TEXT NOT NULL,
                lat REAL NOT NULL,
                lon REAL NOT NULL,
                region_id TEXT NOT NULL,
                dataset_version TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                point_source TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE VIRTUAL TABLE landmarks_rtree USING rtree(
                id, min_lat, max_lat, min_lon, max_lon
            )
        """)
        lm_rows = []
        rt_rows = []
        for idx, lm in enumerate(landmarks, start=1):
            lm_rows.append((
                idx,
                lm["id"],
                lm["name"],
                lm["category"],
                lm["subcategory"],
                lm["lat"],
                lm["lon"],
                region_id,
                version,
                lm["updated_at"],
                lm["point_source"],
            ))
            rt_rows.append((idx, lm["lat"], lm["lat"], lm["lon"], lm["lon"]))

        conn.executemany("INSERT INTO landmarks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", lm_rows)
        conn.executemany("INSERT INTO landmarks_rtree VALUES (?, ?, ?, ?, ?)", rt_rows)
        conn.commit()
    finally:
        conn.close()
    os.replace(tmp_path, sqlite_path)


def package_region(records, region_meta, output_dir, version, updated_at, base_url=None):
    """Clips, deduplicates, writes .json.gz + .sqlite R*Tree + verified manifest cleanly."""
    bounds = region_meta["bounds"]
    region_id = region_meta["regionId"]
    clipped = [dict(r, region_id=region_id, dataset_version=version) for r in records if in_bounds(r["lat"], r["lon"], bounds)]
    deduped = deduplicate_landmarks(clipped)

    os.makedirs(output_dir, exist_ok=True)
    gz_filename = f"{region_id}.json.gz"
    sqlite_filename = f"{region_id}.sqlite"
    manifest_filename = f"{region_id}.manifest.json"

    gz_path = os.path.join(output_dir, gz_filename)
    sqlite_path = os.path.join(output_dir, sqlite_filename)
    manifest_path = os.path.join(output_dir, manifest_filename)

    manifest = {
        "regionId": region_id,
        "regionName": region_meta["regionName"],
        "bounds": bounds,
        "version": version,
        "compressedSize": None,
        "uncompressedSize": None,
        "downloadUrl": (f"{base_url.rstrip('/')}/{gz_filename}" if base_url else None),
        "sha256": None,
        "updatedAt": updated_at,
        "attribution": OSM_ATTRIBUTION,
        "landmarkCount": len(deduped),
    }

    payload = {
        "schemaVersion": DATASET_SCHEMA_VERSION,
        "manifest": manifest,
        "landmarks": deduped,
    }
    raw_bytes = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    compressed_bytes = gzip.compress(raw_bytes, compresslevel=9)
    sha256 = hashlib.sha256(compressed_bytes).hexdigest()

    manifest["compressedSize"] = len(compressed_bytes)
    manifest["uncompressedSize"] = len(raw_bytes)
    manifest["sha256"] = sha256

    # Re-serialize gz so embedded manifest matches final sizes and checksum cleanly
    payload["manifest"] = manifest
    raw_bytes = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    compressed_bytes = gzip.compress(raw_bytes, compresslevel=9)
    sha256 = hashlib.sha256(compressed_bytes).hexdigest()
    manifest["compressedSize"] = len(compressed_bytes)
    manifest["uncompressedSize"] = len(raw_bytes)
    manifest["sha256"] = sha256

    tmp_gz = gz_path + ".tmp"
    with open(tmp_gz, "wb") as f:
        f.write(compressed_bytes)
    os.replace(tmp_gz, gz_path)

    write_sqlite_rtree(sqlite_path, deduped, region_id, version)

    tmp_mf = manifest_path + ".tmp"
    with open(tmp_mf, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
    os.replace(tmp_mf, manifest_path)

    return manifest


def main():
    parser = argparse.ArgumentParser(description="Generate SmartNav offline spatial awareness regional datasets.")
    parser.add_argument("--input", required=True, help="Path to Geofabrik .shp.zip archive or raw .osm/.osm.gz file.")
    parser.add_argument("--output-dir", required=True, help="Output directory outside source control.")
    parser.add_argument("--regions", nargs="+", default=["nellore-ap-in", "andhra-pradesh-in", "tamil-nadu-in"], help="Region IDs to extract.")
    parser.add_argument("--version", default=datetime.now(timezone.utc).strftime("%Y.%m.%d"), help="Dataset version string.")
    parser.add_argument("--base-url", default=None, help="Optional HTTPS base URL if hosting regional .json.gz packs.")
    args = parser.parse_args()

    updated_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    selected_regions = [REGION_PRESETS[r] for r in args.regions if r in REGION_PRESETS]
    if not selected_regions:
        raise SystemExit(f"No valid regions specified. Supported: {', '.join(REGION_PRESETS.keys())}")

    union_bounds = {
        "minLat": min(r["bounds"]["minLat"] for r in selected_regions),
        "maxLat": max(r["bounds"]["maxLat"] for r in selected_regions),
        "minLon": min(r["bounds"]["minLon"] for r in selected_regions),
        "maxLon": max(r["bounds"]["maxLon"] for r in selected_regions),
    }

    if args.input.lower().endswith(".zip"):
        records = extract_from_shp_zip(args.input, union_bounds, args.version, updated_at)
    elif args.input.lower().endswith((".osm", ".osm.gz", ".xml")):
        records = extract_from_osm_xml(args.input, union_bounds, updated_at)
    else:
        raise SystemExit("Unsupported input format. Supply Geofabrik .shp.zip or raw .osm/.osm.gz.")

    manifests = []
    for reg in selected_regions:
        m = package_region(records, reg, args.output_dir, args.version, updated_at, args.base_url)
        manifests.append(m)
        print(f"Generated {m['regionId']}: {m['landmarkCount']} landmarks, {m['compressedSize']} bytes (.json.gz), sha256={m['sha256'][:12]}...")

    catalog_path = os.path.join(args.output_dir, "manifest.json")
    with open(catalog_path, "w", encoding="utf-8") as f:
        json.dump({"schemaVersion": DATASET_SCHEMA_VERSION, "regions": manifests}, f, indent=2, ensure_ascii=False)


if __name__ == "__main__":
    main()
