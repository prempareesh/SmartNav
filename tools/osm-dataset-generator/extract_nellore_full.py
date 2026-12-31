#!/usr/bin/env python3
"""
Extracts EVERY named place, locality, POI, temple/mosque/church, transport stop,
traffic signal/crossing, named building, and named road in the Nellore District
from the local Geofabrik South India shapefile archive (southern-zone-latest-free.shp.zip).
Zero external dependencies — pure Python 3 stdlib.
"""

import gzip
import hashlib
import json
import os
import struct
import zipfile
from datetime import datetime, timezone

from extract_osm import _dbf_records, _polygon_representative_point, OSM_ATTRIBUTION

# Full Nellore District bounding box
MIN_LAT, MAX_LAT = 13.70, 15.10
MIN_LON, MAX_LON = 79.35, 80.25

ZIP_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "osm-downloads", "southern-zone-latest-free.shp.zip")
OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "spatial-datasets")
OUT_GZ = os.path.join(OUT_DIR, "nellore-full-places.json.gz")
OUT_MANIFEST = os.path.join(OUT_DIR, "nellore-full-places.manifest.json")

FCLASS_TO_CATEGORY = {
    "school": "school",
    "kindergarten": "school",
    "college": "college_university",
    "university": "college_university",
    "hospital": "hospital",
    "clinic": "clinic",
    "doctors": "clinic",
    "pharmacy": "pharmacy",
    "chemist": "pharmacy",
    "bus_stop": "bus_stop",
    "bus_station": "bus_stop",
    "railway_station": "railway_station",
    "railway_halt": "railway_station",
    "station": "railway_station",
    "police": "police_station",
    "fire_station": "fire_station",
    "bank": "bank_atm",
    "atm": "bank_atm",
    "pedestrian_crossing": "pedestrian_crossing",
    "crossing": "pedestrian_crossing",
    "traffic_signals": "traffic_signal",
    "railway_crossing": "railway_crossing",
    "level_crossing": "railway_crossing",
    "toilet": "public_toilet",
    "toilets": "public_toilet",
}


def iter_shp_rep_points(shp_file):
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
            yield (pt[0], pt[1], "polygon_centroid") if pt else None
        elif stype in (3, 13, 23) and len(body) >= 44:
            xmin, ymin, xmax, ymax = struct.unpack("<dddd", body[4:36])
            # Fast bounding-box check first before unpacking vertices
            if xmax < MIN_LON or xmin > MAX_LON or ymax < MIN_LAT or ymin > MAX_LAT:
                yield None
            else:
                yield ((ymin + ymax) * 0.5, (xmin + xmax) * 0.5, "road_midpoint")
        else:
            yield None


def main():
    layers = [
        ("gis_osm_pois_free_1", False),
        ("gis_osm_pois_a_free_1", False),
        ("gis_osm_places_free_1", True),
        ("gis_osm_places_a_free_1", True),
        ("gis_osm_pofw_free_1", True),
        ("gis_osm_pofw_a_free_1", True),
        ("gis_osm_transport_free_1", False),
        ("gis_osm_transport_a_free_1", False),
        ("gis_osm_traffic_free_1", False),
        ("gis_osm_traffic_a_free_1", False),
        ("gis_osm_buildings_a_free_1", True),
        ("gis_osm_roads_free_1", True),
    ]

    seen_name_cell = set()
    landmarks = []
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    layer_counts = {}

    with zipfile.ZipFile(ZIP_PATH, "r") as zf:
        names = set(zf.namelist())
        for prefix, require_name in layers:
            shp_name = f"{prefix}.shp"
            dbf_name = f"{prefix}.dbf"
            if shp_name not in names or dbf_name not in names:
                continue
            added = 0
            with zf.open(shp_name, "r") as shpf, zf.open(dbf_name, "r") as dbff:
                for pt, row in zip(iter_shp_rep_points(shpf), _dbf_records(dbff)):
                    if pt is None or row is None:
                        continue
                    lat, lon, src = pt
                    if not (MIN_LAT <= lat <= MAX_LAT and MIN_LON <= lon <= MAX_LON):
                        continue
                    name = (row.get("name") or "").strip()
                    fclass = (row.get("fclass") or "").strip().lower()
                    if require_name and not name:
                        continue
                    if not name and fclass not in FCLASS_TO_CATEGORY:
                        continue

                    category = FCLASS_TO_CATEGORY.get(fclass, "landmark")
                    # Deduplicate identical named items within ~250m grid cell (0.0025 deg)
                    dedupe_key = (
                        name.lower() if name else fclass,
                        category,
                        round(lat / 0.0025),
                        round(lon / 0.0025),
                    )
                    if dedupe_key in seen_name_cell:
                        continue
                    seen_name_cell.add(dedupe_key)

                    osm_id = (row.get("osm_id") or "").strip()
                    landmarks.append({
                        "id": f"nl:{osm_id or len(landmarks)}:{prefix[-6:]}",
                        "name": name or fclass.replace("_", " ").title(),
                        "category": category,
                        "subcategory": fclass or "place",
                        "lat": round(lat, 6),
                        "lon": round(lon, 6),
                        "region_id": "nellore-full-places",
                        "point_source": src,
                    })
                    added += 1
            layer_counts[prefix] = added
            print(f"{prefix}: +{added}")

    payload = {
        "schemaVersion": 1,
        "regionId": "nellore-full-places",
        "regionName": "Nellore District (Complete Named Places, Roads, Buildings & POIs)",
        "bounds": {"minLat": MIN_LAT, "maxLat": MAX_LAT, "minLon": MIN_LON, "maxLon": MAX_LON},
        "version": "2026.12.31",
        "updatedAt": now_iso,
        "attribution": OSM_ATTRIBUTION,
        "landmarkCount": len(landmarks),
        "landmarks": landmarks,
    }
    raw_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gz_bytes = gzip.compress(raw_bytes, compresslevel=9)
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(OUT_GZ, "wb") as f:
        f.write(gz_bytes)

    sha256 = hashlib.sha256(gz_bytes).hexdigest()
    manifest = {
        "regionId": "nellore-full-places",
        "regionName": payload["regionName"],
        "bounds": payload["bounds"],
        "version": payload["version"],
        "compressedSize": len(gz_bytes),
        "uncompressedSize": len(raw_bytes),
        "downloadUrl": "/spatial-datasets/nellore-full-places.json.gz",
        "sha256": sha256,
        "updatedAt": now_iso,
        "attribution": OSM_ATTRIBUTION,
        "landmarkCount": len(landmarks),
        "layers": layer_counts,
    }
    with open(OUT_MANIFEST, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(f"DONE: {len(landmarks)} unique Nellore locations -> {len(gz_bytes) / 1024:.1f} KB gz ({len(raw_bytes) / 1024:.1f} KB raw)")


if __name__ == "__main__":
    main()
