/**
 * Argus.AI — Live Voice Navigation Controller (Isolated Module)
 * Uber / Rapido-style animated route map with blind-user avatar,
 * simultaneous nearby landmark announcements (offline OSM + online Overpass fallback),
 * and simultaneous local camera obstacle/person detection (TF.js COCO-SSD)
 * coordinated through a strict priority audio queue (Safety > Navigation > Landmarks).
 */
(function (root) {
  'use strict';

  const TIER = {
    SAFETY: 100,
    NAV: 70,
    LANDMARK: 30
  };

  const CATEGORY_EMOJI = {
    hospital: '🏥',
    clinic: '🩺',
    pharmacy: '💊',
    school: '🏫',
    college_university: '🎓',
    bus_stop: '🚌',
    railway_station: '🚉',
    police_station: '🚓',
    fire_station: '🚒',
    bank_atm: '🏦',
    pedestrian_crossing: '🚸',
    railway_crossing: '🚧',
    traffic_signal: '🚦',
    public_toilet: '🚻',
    landmark: '📍'
  };

  const HAZARD_LABELS = {
    person: { en: 'person', te: 'వ్యక్తి', hi: 'व्यक्ति', urgent: true },
    car: { en: 'car', te: 'కారు', hi: 'कार', urgent: true },
    bus: { en: 'bus', te: 'బస్సు', hi: 'बस', urgent: true },
    truck: { en: 'truck', te: 'లారీ', hi: 'ट्रक', urgent: true },
    train: { en: 'train', te: 'రైలు', hi: 'ट्रेन', urgent: true },
    motorcycle: { en: 'motorcycle', te: 'మోటార్‌సైకిల్', hi: 'मोटरसाइकिल', urgent: true },
    bicycle: { en: 'bicycle', te: 'సైకిల్', hi: 'साइकिल', urgent: true },
    dog: { en: 'dog', te: 'కుక్క', hi: 'कुत्ता', urgent: true },
    cat: { en: 'cat', te: 'పిల్లి', hi: 'बिल्ली', urgent: false },
    cow: { en: 'cow', te: 'ఆవు', hi: 'गाय', urgent: true },
    horse: { en: 'horse', te: 'గుర్రం', hi: 'घोड़ा', urgent: true },
    chair: { en: 'chair', te: 'కుర్చీ', hi: 'कुर्सी', urgent: false },
    couch: { en: 'sofa', te: 'సోఫా', hi: 'सोफा', urgent: false },
    bench: { en: 'bench', te: 'బెంచ్', hi: 'बेंच', urgent: false },
    'dining table': { en: 'table', te: 'టేబుల్', hi: 'मेज़', urgent: false },
    'potted plant': { en: 'plant pot', te: 'పూల కుండీ', hi: 'गमला', urgent: false },
    suitcase: { en: 'suitcase', te: 'సూట్‌కేస్', hi: 'सूटकेस', urgent: false },
    backpack: { en: 'bag', te: 'బ్యాగ్', hi: 'बैग', urgent: false },
    'fire hydrant': { en: 'hydrant obstacle', te: 'అడ్డంకి', hi: 'बाधा', urgent: true },
    'traffic light': { en: 'traffic signal', te: 'ట్రాఫిక్ సిగ్నల్', hi: 'ट्रैफिक सिग्नल', urgent: false },
    'stop sign': { en: 'stop sign', te: 'స్టాప్ సైన్', hi: 'स्टॉप साइन', urgent: false }
  };

  const EXPLICIT_CITY_RE = /\b(bengaluru|bangalore|chennai|madras|hyderabad|secunderabad|tirupati|vijayawada|visakhapatnam|vizag|guntur|kurnool|kadapa|anantapur|mysuru|mysore|coimbatore|madurai|kochi|ernakulam|trivandrum|thiruvananthapuram|mangalore|hubli|ongole|gudur|kavali)\b/i;

  const EARTH_RADIUS_M = 6371000;

  function toRad(deg) {
    return (deg * Math.PI) / 180;
  }

  function toDeg(rad) {
    return (rad * 180) / Math.PI;
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function computeBearingDeg(lat1, lon1, lat2, lon2) {
    const p1 = toRad(lat1);
    const p2 = toRad(lat2);
    const dl = toRad(lon2 - lon1);
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function normalizeAngleDelta(deg) {
    let d = ((deg + 540) % 360) - 180;
    if (d < -180) d += 360;
    return d;
  }

  function roundDistance(meters) {
    if (!Number.isFinite(meters) || meters < 0) return 0;
    if (meters < 20) return Math.round(meters / 5) * 5;
    if (meters < 200) return Math.round(meters / 10) * 10;
    if (meters < 1000) return Math.round(meters / 25) * 25;
    return Math.round(meters / 100) * 100;
  }

  function formatDistanceText(meters, lang) {
    const r = roundDistance(meters);
    if (r >= 1000) {
      const km = (meters / 1000).toFixed(1);
      if (lang === 'te') return `${km} కిలోమీటర్లు`;
      if (lang === 'hi') return `${km} किलोमीटर`;
      return `${km} km`;
    }
    if (lang === 'te') return `${r} మీటర్లు`;
    if (lang === 'hi') return `${r} मीटर`;
    return `${r} m`;
  }

  function formatEtaText(meters, lang) {
    const mins = Math.max(1, Math.round(meters / 75)); // ~4.5 km/h walking speed
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return `${h}h ${m}m`;
    }
    if (lang === 'te') return `${mins} నిమి.`;
    if (lang === 'hi') return `${mins} मि.`;
    return `${mins} min`;
  }

  /**
   * Normalizes joined speech transcripts like "railwaystation", "busstop",
   * "policestation", "trafficsignal" into clean searchable phrases.
   */
  function normalizeDestinationQuery(raw) {
    let q = String(raw || '').replace(/[.?!,।॥]+$/g, '').trim();
    const replacements = [
      [/\brailwaystation\b/gi, 'railway station'],
      [/\btrainstation\b/gi, 'train station'],
      [/\bbusstop\b/gi, 'bus stop'],
      [/\bbusstand\b/gi, 'bus stand'],
      [/\bbusstation\b/gi, 'bus station'],
      [/\bpolicestation\b/gi, 'police station'],
      [/\bfirestation\b/gi, 'fire station'],
      [/\bmedicalshop\b/gi, 'medical shop'],
      [/\btrafficsignal\b/gi, 'traffic signal'],
      [/\bpublictoilet\b/gi, 'public toilet'],
      [/\bpedestriancrossing\b/gi, 'pedestrian crossing'],
      [/\bmetrostation\b/gi, 'metro station'],
      [/రైల్వే\s*స్టేషన్|రైల్వేస్టేషన్|ట్రైన్\s*స్టేషన్/g, 'railway station'],
      [/బస్\s*స్టాప్|బస్టాండ్|బస్\s*స్టాండ్|బస్\s*స్టేషన్/g, 'bus stop'],
      [/ఆసుపత్రి|హాస్పిటల్|ఆస్పత్రి/g, 'hospital'],
      [/క్లినిక్/g, 'clinic'],
      [/ఫార్మసీ|మెడికల్\s*షాప్|మందుల\s*షాప్/g, 'pharmacy'],
      [/పాఠశాల|స్కూల్/g, 'school'],
      [/కళాశాల|కాలేజీ|కాలేజ్/g, 'college'],
      [/పోలీస్\s*స్టేషన్/g, 'police station'],
      [/బ్యాంక్/g, 'bank'],
      [/ఏటీఎం/g, 'atm'],
      [/నెల్లూరు/g, 'Nellore'],
      [/रेलवे\s*स्टेशन|रेलवेस्टेशन|ट्रेन\s*स्टेशन/g, 'railway station'],
      [/बस\s*स्टॉप|बस\s*स्टैंड|बस\s*स्टेशन/g, 'bus stop'],
      [/अस्पताल|हॉस्पिटल/g, 'hospital'],
      [/क्लिनिक/g, 'clinic'],
      [/दवाखाना|मेडिकल\s*स्टोर|फार्मेसी/g, 'pharmacy'],
      [/स्कूल|विद्यालय/g, 'school'],
      [/कॉलेज|महाविद्यालय/g, 'college'],
      [/पुलिस\s*स्टेशन|थाना/g, 'police station'],
      [/बैंक/g, 'bank'],
      [/एटीएम/g, 'atm'],
      [/नेल्लोर/g, 'Nellore']
    ];
    for (const [re, rep] of replacements) {
      q = q.replace(re, rep);
    }
    return q.replace(/\s+/g, ' ').trim();
  }

  function parseCompassDirection(raw) {
    const q = String(raw || '').toLowerCase().trim();
    const entries = [
      ['northeast', 45, /\b(north[\s-]?east|ఈశాన్యం|उत्तर[\s-]?पूर्व)\b/i],
      ['northwest', 315, /\b(north[\s-]?west|వాయువ్యం|उत्तर[\s-]?पश्चिम)\b/i],
      ['southeast', 135, /\b(south[\s-]?east|ఆగ్నేయం|दक्षिण[\s-]?पूर्व)\b/i],
      ['southwest', 225, /\b(south[\s-]?west|నైరుతి|दक्षिण[\s-]?पश्चिम)\b/i],
      ['north', 0, /\b(north|ఉత్తరం|उत्तर)\b/i],
      ['east', 90, /\b(east|తూర్పు|पूर्व)\b/i],
      ['south', 180, /\b(south|దక్షిణం|दक्षिण)\b/i],
      ['west', 270, /\b(west|పడమర|पश्चिम)\b/i]
    ];
    for (const [key, bearingDeg, re] of entries) {
      if (re.test(q)) return { key, bearingDeg };
    }
    return null;
  }

  function relativeDirectionFromBearing(targetBearingDeg, headingDeg, lang) {
    if (!Number.isFinite(headingDeg)) {
      const idx = Math.round(((targetBearingDeg % 360) + 360) % 360 / 45) % 8;
      const en = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
      const te = ['ఉత్తరం', 'ఈశాన్యం', 'తూర్పు', 'ఆగ్నేయం', 'దక్షిణం', 'నైరుతి', 'పడమర', 'వాయువ్యం'];
      const hi = ['उत्तर', 'उत्तर-पूर्व', 'पूर्व', 'दक्षिण-पूर्व', 'दक्षिण', 'दक्षिण-पश्चिम', 'पश्चिम', 'उत्तर-पश्चिम'];
      if (lang === 'te') return `${te[idx]} వైపు`;
      if (lang === 'hi') return `${hi[idx]} दिशा में`;
      return `to the ${en[idx]}`;
    }
    const delta = normalizeAngleDelta(targetBearingDeg - headingDeg);
    if (Math.abs(delta) <= 30) return lang === 'te' ? 'సూటిగా ముందు' : (lang === 'hi' ? 'सीधे आगे' : 'ahead');
    if (delta > 30 && delta <= 135) return lang === 'te' ? 'మీ కుడి వైపు' : (lang === 'hi' ? 'आपकी दाईं ओर' : 'on your right');
    if (delta < -30 && delta >= -135) return lang === 'te' ? 'మీ ఎడమ వైపు' : (lang === 'hi' ? 'आपकी बाईं ओर' : 'on your left');
    return lang === 'te' ? 'మీ వెనుక' : (lang === 'hi' ? 'आपके पीछे' : 'behind you');
  }

  function destinationPoint(lat, lon, bearingDeg, distanceMeters) {
    const brng = toRad(bearingDeg);
    const d = distanceMeters / EARTH_RADIUS_M;
    const p1 = toRad(lat);
    const l1 = toRad(lon);
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(brng));
    const l2 = l1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return { lat: toDeg(p2), lon: toDeg(l2) };
  }

  function buildCumulativeDistances(points) {
    const cum = [0];
    let total = 0;
    for (let i = 1; i < points.length; i++) {
      total += haversineMeters(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
      cum.push(total);
    }
    return { cumulative: cum, totalMeters: total };
  }

  /**
   * Interpolates a smooth position and bearing along a route polyline.
   */
  function interpolateAlongRoute(points, cumDistances, distanceMeters) {
    if (!points || points.length === 0) return null;
    if (points.length === 1 || distanceMeters <= 0) {
      const b = points.length > 1 ? computeBearingDeg(points[0].lat, points[0].lon, points[1].lat, points[1].lon) : 0;
      return { lat: points[0].lat, lon: points[0].lon, bearingDeg: b, segmentIndex: 0 };
    }
    const lastIdx = points.length - 1;
    const total = cumDistances[lastIdx] || 0;
    if (distanceMeters >= total) {
      const b = computeBearingDeg(points[lastIdx - 1].lat, points[lastIdx - 1].lon, points[lastIdx].lat, points[lastIdx].lon);
      return { lat: points[lastIdx].lat, lon: points[lastIdx].lon, bearingDeg: b, segmentIndex: lastIdx - 1 };
    }
    let idx = 0;
    for (let i = 1; i < cumDistances.length; i++) {
      if (cumDistances[i] >= distanceMeters) {
        idx = i - 1;
        break;
      }
    }
    const segStart = cumDistances[idx];
    const segLen = Math.max(0.001, cumDistances[idx + 1] - segStart);
    const t = Math.max(0, Math.min(1, (distanceMeters - segStart) / segLen));
    const pA = points[idx];
    const pB = points[idx + 1];
    return {
      lat: pA.lat + (pB.lat - pA.lat) * t,
      lon: pA.lon + (pB.lon - pA.lon) * t,
      bearingDeg: computeBearingDeg(pA.lat, pA.lon, pB.lat, pB.lon),
      segmentIndex: idx
    };
  }

  function formatObstacleSpeech(className, sector, isClose, lang) {
    const meta = HAZARD_LABELS[className] || { en: className, te: className, hi: className, urgent: false };
    const name = meta[lang] || meta.en;
    if (lang === 'te') {
      const pos = sector === 'left' ? 'మీ ఎడమ వైపు' : (sector === 'right' ? 'మీ కుడి వైపు' : 'ముందు');
      return isClose ? `జాగ్రత్త! ${pos} దగ్గరలో ${name} ఉంది.` : `${pos} ${name} ఉంది.`;
    }
    if (lang === 'hi') {
      const pos = sector === 'left' ? 'बाईं ओर' : (sector === 'right' ? 'दाईं ओर' : 'आगे');
      return isClose ? `सावधान! ${pos} बहुत पास ${name} है।` : `${pos} ${name} है।`;
    }
    const cap = name.charAt(0).toUpperCase() + name.slice(1);
    const pos = sector === 'left' ? 'on your left' : (sector === 'right' ? 'on your right' : 'ahead');
    return isClose ? `Caution! ${cap} very close ${pos}.` : `${cap} ${pos}.`;
  }

  function formatLandmarkSpeech(lm, distMeters, relDir, lang) {
    const dist = formatDistanceText(distMeters, lang);
    const name = lm.name || lm.category.replace(/_/g, ' ');
    if (lang === 'te') return `${name}, సుమారు ${dist} దూరంలో ${relDir}.`;
    if (lang === 'hi') return `${name}, लगभग ${dist} दूर ${relDir}।`;
    return `${name}, approximately ${dist} ${relDir}.`;
  }

  /**
   * Non-overlapping Priority Speech Queue:
   * Tier 1 SAFETY (100) immediately preempts NAV (70) and LANDMARK (30).
   */
  class PrioritySpeechQueue {
    constructor(opts = {}) {
      this.speakFn = opts.speakFn || null;
      this.cancelFn = opts.cancelFn || null;
      this.onEmit = opts.onEmit || null;
      this.nowFn = opts.nowFn || (() => Date.now());
      this.muted = false;
      this.current = null;
      this.queue = [];
      this.cooldowns = new Map();
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      if (this.muted) {
        this.clear();
      }
    }

    clear() {
      this.queue = [];
      this.current = null;
      if (this.cancelFn) {
        try { this.cancelFn(); } catch (e) {}
      }
    }

    enqueue(item) {
      const now = this.nowFn();
      const text = String(item && item.text || '').trim();
      if (!text) return false;
      const tier = Number(item.tier) || TIER.LANDMARK;
      const tag = item.tag || (tier >= TIER.SAFETY ? 'SAFETY' : (tier >= TIER.NAV ? 'ROUTE' : 'LANDMARK'));
      const cooldownMs = Number.isFinite(item.cooldownMs) ? item.cooldownMs : 0;
      if (item.dedupeKey && cooldownMs > 0) {
        const last = this.cooldowns.get(item.dedupeKey);
        if (last !== undefined && (now - last) < cooldownMs) {
          return false;
        }
        this.cooldowns.set(item.dedupeKey, now);
      }

      if (this.onEmit) {
        this.onEmit({ text, tier, tag });
      }
      if (this.muted) return true;

      const entry = {
        text,
        tier,
        tag,
        createdAt: now,
        maxAgeMs: item.maxAgeMs || (tier >= TIER.SAFETY ? 4000 : 8000)
      };

      // Higher tier immediately preempts lower tier speech
      if (this.current && tier > this.current.tier) {
        this.current = null;
        if (this.cancelFn) {
          try { this.cancelFn(); } catch (e) {}
        }
        this._start(entry);
        return true;
      }

      if (!this.current) {
        this._start(entry);
        return true;
      }

      // Drop duplicate queued text and sort by descending tier
      if (!this.queue.some((q) => q.text === text)) {
        this.queue.push(entry);
        this.queue.sort((a, b) => b.tier - a.tier || a.createdAt - b.createdAt);
        if (this.queue.length > 4) this.queue.length = 4;
      }
      return true;
    }

    _start(entry) {
      this.current = entry;
      const done = () => {
        if (this.current === entry) {
          this.current = null;
          this._pump();
        }
      };
      if (!this.speakFn) {
        done();
        return;
      }
      try {
        this.speakFn(entry, done);
      } catch (e) {
        done();
      }
    }

    _pump() {
      if (this.muted || this.current) return;
      const now = this.nowFn();
      while (this.queue.length > 0) {
        const next = this.queue.shift();
        if ((now - next.createdAt) <= next.maxAgeMs) {
          this._start(next);
          return;
        }
      }
    }
  }

  function createBlindUserAvatarHtml(headingDeg) {
    return (
      `<div class="user-avatar-root">` +
        `<div class="user-pulse-ring"></div>` +
        `<div class="user-heading-cone" style="transform: rotate(${Math.round(headingDeg || 0)}deg);"></div>` +
        `<div class="user-avatar-core" aria-label="Your position">` +
          `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
            `<circle cx="11" cy="4.5" r="2" fill="currentColor" stroke="none"></circle>` +
            `<path d="M10.5 8l-2 5.5-2 6"></path>` +
            `<path d="M11 8.5l2.5 4.5 2.5 6.5"></path>` +
            `<path d="M12.5 10l3.5 2.5 4 7" stroke="#f97316" stroke-width="2.1"></path>` +
          `</svg>` +
        `</div>` +
      `</div>`
    );
  }

  function buildManeuverInstruction(step, lang) {
    if (!step || !step.maneuver) return '';
    const m = step.maneuver;
    const type = m.type || '';
    const mod = m.modifier || '';
    const road = step.name ? (lang === 'te' ? ` (${step.name})` : (lang === 'hi' ? ` (${step.name})` : ` onto ${step.name}`)) : '';
    if (type === 'arrive') {
      if (lang === 'te') return 'మీ గమ్యస్థానానికి చేరుకున్నారు';
      if (lang === 'hi') return 'आप अपने गंतव्य पर पहुँच गए हैं';
      return 'Arrive at destination';
    }
    if (type === 'depart') {
      if (lang === 'te') return `నేరుగా నడవడం ప్రారంభించండి${road}`;
      if (lang === 'hi') return `सीधे चलना शुरू करें${road}`;
      return `Start walking straight${road}`;
    }
    if (/left/i.test(mod)) {
      if (lang === 'te') return `ఎడమ వైపు తిరగండి${road}`;
      if (lang === 'hi') return `बाईं ओर मुड़ें${road}`;
      return `Turn left${road}`;
    }
    if (/right/i.test(mod)) {
      if (lang === 'te') return `కుడి వైపు తిరగండి${road}`;
      if (lang === 'hi') return `दाईं ओर मुड़ें${road}`;
      return `Turn right${road}`;
    }
    if (/uturn/i.test(mod)) {
      if (lang === 'te') return 'వెనుకకు తిరగండి';
      if (lang === 'hi') return 'यू-टर्न लें';
      return 'Make a U-turn';
    }
    if (lang === 'te') return `నేరుగా కొనసాగండి${road}`;
    if (lang === 'hi') return `सीधे आगे बढ़ें${road}`;
    return `Continue straight${road}`;
  }

  /**
   * Instant local search over loaded OpenStreetMap landmark arrays.
   * Normalizes joined words (e.g. "railwaystation" -> "railway station"),
   * ranks exact > prefix > substring > token > category matches, and breaks ties by distance.
   */
  function searchDatasetLandmarks(landmarks, rawQuery, refPos = null, limit = 6, opts = {}) {
    const q = normalizeDestinationQuery(rawQuery).toLowerCase();
    if (!q || !Array.isArray(landmarks) || landmarks.length === 0) return [];
    const tokens = q.split(/[^a-z0-9\u0C00-\u0C7F\u0900-\u097F]+/i).filter((t) => t.length >= 2);
    const hasExplicitCity = EXPLICIT_CITY_RE.test(q);
    const maxDistMeters = Number.isFinite(opts.maxDistanceMeters) && !hasExplicitCity
      ? opts.maxDistanceMeters
      : Infinity;
    const catAliases = {
      hospital: 'hospital',
      clinic: 'clinic',
      pharmacy: 'pharmacy',
      medical: 'pharmacy',
      school: 'school',
      college: 'college_university',
      university: 'college_university',
      bus: 'bus_stop',
      railway: 'railway_station',
      train: 'railway_station',
      station: 'railway_station',
      police: 'police_station',
      fire: 'fire_station',
      bank: 'bank_atm',
      atm: 'bank_atm',
      crossing: 'pedestrian_crossing',
      signal: 'traffic_signal',
      toilet: 'public_toilet'
    };
    let catHint = null;
    for (const tk of tokens) {
      if (catAliases[tk]) {
        catHint = catAliases[tk];
        break;
      }
    }

    const isPureCategoryQuery = Boolean(
      catHint &&
      tokens.length <= 2 &&
      tokens.every((tk) => Boolean(catAliases[tk]) || /^(stop|stand|station|shop|office|light)$/i.test(tk))
    );

    const seen = new Set();
    const scored = [];
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      if (!lm || !Number.isFinite(lm.lat) || !Number.isFinite(lm.lon)) continue;
      const nameLower = String(lm.name || '').toLowerCase();
      const catLower = String(lm.category || '').replace(/_/g, ' ').toLowerCase();

      const dedupeKey = `${nameLower}|${Math.round(lm.lat * 1000)}|${Math.round(lm.lon * 1000)}`;
      if (seen.has(dedupeKey)) continue;

      const distMeters = (refPos && Number.isFinite(refPos.lat) && Number.isFinite(refPos.lon))
        ? haversineMeters(refPos.lat, refPos.lon, lm.lat, lm.lon)
        : Infinity;

      if (distMeters > maxDistMeters) continue;

      let score = 0;
      if (isPureCategoryQuery && lm.category === catHint) {
        score = 92;
      } else if (nameLower && nameLower === q) {
        score = 100;
      } else if (nameLower && nameLower.startsWith(q)) {
        score = 85;
      } else if (nameLower && nameLower.includes(q)) {
        score = isPureCategoryQuery ? 45 : 70;
      } else if (tokens.length > 0 && (nameLower || catLower)) {
        let hits = 0;
        for (let j = 0; j < tokens.length; j++) {
          if (nameLower.includes(tokens[j]) || catLower.includes(tokens[j])) hits++;
        }
        if (hits === tokens.length) score = 58;
        else if (hits > 0 && hits >= Math.ceil(tokens.length * 0.6)) score = 30 + hits * 5;
      }
      if (score === 0 && catHint && lm.category === catHint) {
        score = 22;
      }
      if (score <= 0) continue;

      // Strong proximity preference: local matches within 15km/50km ALWAYS outrank distant namesake matches
      if (Number.isFinite(distMeters) && !hasExplicitCity) {
        if (distMeters <= 15000) score += 18;
        else if (distMeters <= 45000) score += 8;
        else if (distMeters > 100000) score -= 25;
      }

      seen.add(dedupeKey);
      scored.push({
        id: lm.id,
        name: lm.name || catLower || 'Landmark',
        category: lm.category || 'landmark',
        lat: lm.lat,
        lon: lm.lon,
        score,
        distMeters
      });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.distMeters - b.distMeters;
    });
    return scored.slice(0, Math.max(1, limit));
  }

  class LiveNavigationApp {
    constructor() {
      this.lang = this._detectInitialLanguage();
      this.destinationQuery = '';
      this.currentPos = null; // { lat, lon, headingDeg, accuracy, source: 'gps'|'saved'|'sim' }
      this.routePoints = []; // [{ lat, lon }]
      this.routeCumDist = [0];
      this.routeTotalDist = 0;
      this.routeSteps = []; // [{ lat, lon, instruction, distanceMeters, announced }]
      this.routeTarget = null; // { name, lat, lon, category }
      this.isRealStreetRoute = false;

      this.nearbyLandmarks = [];
      this.announcedLandmarkState = new Map(); // id -> lastThreshold
      this.landmarkVoiceEnabled = true;
      this.cameraGuardEnabled = true;
      this.voiceEnabled = true;

      this.isSimulating = false;
      this.simDistanceMeters = 0;
      this.simLastFrameTs = 0;
      this.simRafId = null;

      this.avatarDisplayPos = null;
      this.avatarAnimRaf = null;
      this.watchId = null;
      this.hasCenteredOnce = false;
      this.followUser = true;
      this.arrived = false;
      this.navActive = false;

      // Map state (MapLibre GL JS + OpenFreeMap vector tiles, zero API key; Canvas fallback offline)
      this.map = null;
      this.mapLoaded = false;
      this.pendingRouteDraw = false;
      this.pendingLandmarkDraw = false;
      this.useCanvasMap = false;
      this.userMarker = null;
      this.destMarker = null;
      this.landmarkMarkers = new Map();

      // Offline SpatialAwarenessService instance + complete Nellore places index
      this.spatialService = null;
      this.nelloreFullPlaces = [];
      this._spatialInitPromise = null;
      this._datasetBgLoading = false;
      this._pickStartOnMap = false;
      this._bestGpsAccuracy = Infinity;
      this._lastRoutedGpsAccuracy = Infinity;

      // Background PathGuide Pro (NightVisionCore) + Object Detection Pro (COCO-SSD)
      this.nightVisionCore = null;
      this.cameraStream = null;
      this.cocoModel = null;
      this.detectTimer = null;
      this.isDetectingFrame = false;

      // Voice destination mic
      this.destRecognition = null;

      this.speechQueue = new PrioritySpeechQueue({
        speakFn: (entry, done) => this._browserSpeak(entry.text, done),
        cancelFn: () => {
          if (typeof window !== 'undefined' && window.speechSynthesis) {
            try { window.speechSynthesis.cancel(); } catch (e) {}
          }
        },
        onEmit: (entry) => this._showTicker(entry.tag, entry.text)
      });

      this.els = {};
    }

    _detectInitialLanguage() {
      try {
        const params = new URLSearchParams(window.location.search);
        const qp = params.get('lang');
        if (qp === 'te' || qp === 'hi' || qp === 'en') return qp;
      } catch (e) {}
      if (root.ArgusShared && root.ArgusShared.language && typeof root.ArgusShared.language.getSaved === 'function') {
        const saved = root.ArgusShared.language.getSaved();
        if (saved === 'te' || saved === 'hi' || saved === 'en') return saved;
      }
      return 'en';
    }

    _bindElements() {
      const ids = [
        'map', 'offline-map-canvas', 'dest-search-form', 'dest-input', 'btn-voice-dest',
        'btn-start-route', 'mode-chip', 'mode-chip-text', 'voice-ticker', 'ticker-tag',
        'ticker-text', 'btn-recenter', 'turn-primary', 'turn-secondary', 'turn-icon',
        'metric-distance', 'metric-eta', 'metric-landmarks', 'metric-guard',
        'feed-landmark-text', 'feed-obstacle', 'feed-obstacle-text',
        'btn-simulate', 'btn-simulate-label', 'btn-camera-toggle', 'btn-landmark-toggle',
        'btn-voice-toggle', 'btn-stop-nav', 'camera-pip', 'pip-status-dot',
        'pip-collapse-btn', 'obstacle-video', 'obstacle-overlay', 'pip-alert-badge',
        'pip-placeholder', 'pip-night-tag',
        'dest-suggestions', 'dataset-pill', 'gps-fallback-bar', 'gps-fb-label',
        'btn-retry-gps', 'btn-start-dataset', 'btn-pick-start-map'
      ];
      for (const id of ids) {
        this.els[id] = document.getElementById(id);
      }
    }

    async init() {
      this._bindElements();
      this._bindEvents();
      this._initMap();
      this._spatialInitPromise = this._initSpatialService();

      const params = new URLSearchParams(window.location.search);
      const queryDest = params.get('destination') || params.get('dest') || '';
      const autoSimulate = params.get('simulate') === '1';

      if (queryDest) {
        this.destinationQuery = normalizeDestinationQuery(queryDest);
        if (this.els['dest-input']) this.els['dest-input'].value = this.destinationQuery;
        this._setTurnUI(`Finding route to ${this.destinationQuery}…`, 'Loading dataset & GPS location…');
      }

      // Start camera obstacle guard simultaneously without blocking route setup
      this.startCameraObstacleGuard();

      // Await GPS lock attempt AND fast Nellore dataset pack together so route lookup never races empty DB
      await Promise.all([
        this._startLocationTracking(),
        this._spatialInitPromise
      ]);

      if (!this.currentPos) {
        this._showGpsFallbackBar('No GPS fix yet — tap Retry GPS, Use Nellore Dataset, or Tap Map Start.');
      } else {
        this._hideGpsFallbackBar();
        if (this.nearbyLandmarks.length === 0) {
          this._loadNearbyLandmarksAroundRoute().catch(() => {});
        }
      }

      if (this.destinationQuery) {
        await this.planAndStartNavigation(this.destinationQuery, { autoSimulate });
      }
    }

    _bindEvents() {
      if (this.els['dest-search-form']) {
        this.els['dest-search-form'].addEventListener('submit', (e) => {
          e.preventDefault();
          this._hideSuggestions();
          const val = normalizeDestinationQuery(this.els['dest-input'] ? this.els['dest-input'].value : '');
          if (val) {
            this.planAndStartNavigation(val);
          }
        });
      }

      if (this.els['dest-input']) {
        this.els['dest-input'].addEventListener('input', () => this._renderSuggestions(this.els['dest-input'].value));
        this.els['dest-input'].addEventListener('focus', () => this._renderSuggestions(this.els['dest-input'].value));
        this.els['dest-input'].addEventListener('blur', () => {
          setTimeout(() => this._hideSuggestions(), 180);
        });
      }

      if (this.els['btn-retry-gps']) {
        this.els['btn-retry-gps'].addEventListener('click', () => this._retryGpsNow());
      }

      if (this.els['btn-start-dataset']) {
        this.els['btn-start-dataset'].addEventListener('click', () => {
          this.setManualStartLocation(14.4426, 79.9865, 'Nellore City Center');
        });
      }

      if (this.els['btn-pick-start-map']) {
        this.els['btn-pick-start-map'].addEventListener('click', () => {
          this._pickStartOnMap = !this._pickStartOnMap;
          this.els['btn-pick-start-map'].classList.toggle('active', this._pickStartOnMap);
          this.els['btn-pick-start-map'].setAttribute('aria-pressed', String(this._pickStartOnMap));
          if (this._pickStartOnMap) {
            this._setTurnUI('Tap anywhere on map', 'Tap your starting spot on the map to place the avatar.');
            this.speechQueue.enqueue({ text: 'Tap anywhere on the map to set your start location.', tier: TIER.NAV, tag: 'ROUTE' });
          }
        });
      }

      if (this.els['btn-voice-dest']) {
        this.els['btn-voice-dest'].addEventListener('click', () => this._toggleDestinationMic());
      }

      if (this.els['btn-recenter']) {
        this.els['btn-recenter'].addEventListener('click', () => {
          this.followUser = true;
          if (this.currentPos) this._centerMap(this.currentPos.lat, this.currentPos.lon, 16);
        });
      }

      if (this.els['btn-simulate']) {
        this.els['btn-simulate'].addEventListener('click', () => this.toggleSimulation());
      }

      if (this.els['btn-camera-toggle']) {
        this.els['btn-camera-toggle'].addEventListener('click', () => this.toggleCameraGuard());
      }

      if (this.els['btn-landmark-toggle']) {
        this.els['btn-landmark-toggle'].addEventListener('click', () => {
          this.landmarkVoiceEnabled = !this.landmarkVoiceEnabled;
          this.els['btn-landmark-toggle'].classList.toggle('active', this.landmarkVoiceEnabled);
          this.els['btn-landmark-toggle'].setAttribute('aria-pressed', String(this.landmarkVoiceEnabled));
        });
      }

      if (this.els['btn-voice-toggle']) {
        this.els['btn-voice-toggle'].addEventListener('click', () => {
          this.voiceEnabled = !this.voiceEnabled;
          this.speechQueue.setMuted(!this.voiceEnabled);
          this.els['btn-voice-toggle'].classList.toggle('active', this.voiceEnabled);
          this.els['btn-voice-toggle'].setAttribute('aria-pressed', String(this.voiceEnabled));
          const label = this.els['btn-voice-toggle'].querySelector('span:last-child');
          if (label) label.textContent = this.voiceEnabled ? 'Voice' : 'Muted';
        });
      }

      if (this.els['btn-stop-nav']) {
        this.els['btn-stop-nav'].addEventListener('click', () => this.stopNavigation());
      }

      if (this.els['pip-collapse-btn']) {
        this.els['pip-collapse-btn'].addEventListener('click', () => {
          const collapsed = this.els['camera-pip'].classList.toggle('collapsed');
          this.els['pip-collapse-btn'].textContent = collapsed ? '+' : '−';
        });
      }

      window.addEventListener('pagehide', () => this.dispose());
      window.addEventListener('beforeunload', () => this.dispose());
    }

    _initMap() {
      if (typeof root.maplibregl === 'object' && root.maplibregl && this.els['map']) {
        try {
          this.map = new root.maplibregl.Map({
            container: this.els['map'],
            style: 'https://tiles.openfreemap.org/styles/liberty', // Open-source GitHub OpenFreeMap, zero API key
            center: [79.9865, 14.4426],
            zoom: 14,
            pitch: 42,
            bearing: 0,
            antialias: true
          });

          this.map.on('load', () => {
            this.mapLoaded = true;
            this._ensureMapRouteLayers();
            if (this.pendingRouteDraw) {
              this.pendingRouteDraw = false;
              this._drawRouteOnMap();
            }
            if (this.pendingLandmarkDraw) {
              this.pendingLandmarkDraw = false;
              this._drawLandmarkMarkers();
            }
          });

          this.map.on('dragstart', () => {
            this.followUser = false;
          });

          this.map.on('click', (ev) => {
            if (!this._pickStartOnMap || !ev || !ev.lngLat) return;
            this._pickStartOnMap = false;
            if (this.els['btn-pick-start-map']) {
              this.els['btn-pick-start-map'].classList.remove('active');
              this.els['btn-pick-start-map'].setAttribute('aria-pressed', 'false');
            }
            this.setManualStartLocation(ev.lngLat.lat, ev.lngLat.lng, 'Selected Map Point');
          });

          this.map.on('error', () => {
            if (!this.mapLoaded) {
              this._switchToCanvasFallback();
            }
          });

          this.useCanvasMap = false;
          return;
        } catch (e) {
          this.map = null;
        }
      }
      this._switchToCanvasFallback();
    }

    _switchToCanvasFallback() {
      if (this.map) {
        try { this.map.remove(); } catch (e) {}
        this.map = null;
      }
      this.mapLoaded = false;
      this.useCanvasMap = true;
      if (this.els['offline-map-canvas']) {
        this.els['offline-map-canvas'].classList.remove('hidden');
      }
      this._renderOfflineCanvasMap();
    }

    _ensureMapRouteLayers() {
      if (!this.map || !this.mapLoaded) return;
      const emptyLine = { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} };

      if (!this.map.getSource('argus-traveled')) {
        this.map.addSource('argus-traveled', { type: 'geojson', data: emptyLine });
        this.map.addLayer({
          id: 'argus-traveled-line',
          type: 'line',
          source: 'argus-traveled',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#64748b', 'line-width': 6, 'line-opacity': 0.72 }
        });
      }
      if (!this.map.getSource('argus-remaining')) {
        this.map.addSource('argus-remaining', { type: 'geojson', data: emptyLine });
        this.map.addLayer({
          id: 'argus-remaining-casing',
          type: 'line',
          source: 'argus-remaining',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ffffff', 'line-width': 11, 'line-opacity': 0.85 }
        });
        this.map.addLayer({
          id: 'argus-remaining-line',
          type: 'line',
          source: 'argus-remaining',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ea580c', 'line-width': 7, 'line-opacity': 0.96 }
        });
        this.map.addLayer({
          id: 'argus-remaining-dash',
          type: 'line',
          source: 'argus-remaining',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': '#fff7ed',
            'line-width': 2.5,
            'line-dasharray': [1.5, 2.2],
            'line-opacity': 0.92
          }
        });
      }
    }

    _setDatasetPill(text) {
      if (this.els['dataset-pill']) {
        this.els['dataset-pill'].textContent = text;
      }
    }

    _showGpsFallbackBar(label) {
      if (this.els['gps-fb-label'] && label) this.els['gps-fb-label'].textContent = label;
      if (this.els['gps-fallback-bar']) this.els['gps-fallback-bar'].classList.remove('hidden');
    }

    _hideGpsFallbackBar() {
      if (this.els['gps-fallback-bar']) this.els['gps-fallback-bar'].classList.add('hidden');
    }

    _hideSuggestions() {
      if (this.els['dest-suggestions']) this.els['dest-suggestions'].classList.add('hidden');
    }

    _renderSuggestions(rawQuery) {
      const box = this.els['dest-suggestions'];
      if (!box) return;
      const q = String(rawQuery || '').trim();
      const pool = this._getCombinedDatasetPool();
      if (pool.length === 0 || q.length < 2) {
        this._hideSuggestions();
        return;
      }
      const matches = searchDatasetLandmarks(pool, q, this.currentPos, 6, { maxDistanceMeters: 80000 });
      if (matches.length === 0) {
        this._hideSuggestions();
        return;
      }
      box.innerHTML = '';
      for (const m of matches) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dest-suggestion-item';
        btn.setAttribute('role', 'option');
        const distLabel = Number.isFinite(m.distMeters) ? formatDistanceText(m.distMeters, this.lang) : (m.category || '').replace(/_/g, ' ');
        const iconSpan = document.createElement('span');
        iconSpan.textContent = CATEGORY_EMOJI[m.category] || '📍';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'dest-sugg-name';
        nameSpan.textContent = m.name;
        const metaSpan = document.createElement('span');
        metaSpan.className = 'dest-sugg-meta';
        metaSpan.textContent = distLabel;
        btn.appendChild(iconSpan);
        btn.appendChild(nameSpan);
        btn.appendChild(metaSpan);
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          this._hideSuggestions();
          if (this.els['dest-input']) this.els['dest-input'].value = m.name;
          this.planAndStartNavigation(m.name, { directTarget: m });
        });
        box.appendChild(btn);
      }
      box.classList.remove('hidden');
    }

    async setManualStartLocation(lat, lon, label = 'Dataset Start') {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      this.currentPos = {
        lat,
        lon,
        headingDeg: 0,
        accuracy: 25,
        source: 'dataset'
      };
      this._setModeChip('DATASET', 'offline');
      this._hideGpsFallbackBar();
      this._updateUserMarker(lat, lon, 0);
      this._centerMap(lat, lon, 15);
      this._setTurnUI(`Start set: ${label}`, 'Search or speak a destination to draw your route.');
      this.speechQueue.enqueue({ text: `Start location set to ${label} using dataset mode.`, tier: TIER.NAV, tag: 'ROUTE' });
      if (this.destinationQuery) {
        await this.planAndStartNavigation(this.destinationQuery);
      } else {
        await this._loadNearbyLandmarksAroundRoute();
      }
    }

    _retryGpsNow() {
      if (!navigator.geolocation) {
        this._showGpsFallbackBar('Geolocation unavailable in this browser — use Nellore Dataset or Tap Map Start.');
        this.speechQueue.enqueue({ text: 'GPS is unavailable in this browser. Tap Use Nellore Dataset to navigate.', tier: TIER.NAV, tag: 'ROUTE' });
        return;
      }
      this._setModeChip('CHECKING', 'offline');
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const c = pos.coords;
          this._saveLastGps(c.latitude, c.longitude);
          this.currentPos = {
            lat: c.latitude,
            lon: c.longitude,
            headingDeg: Number.isFinite(c.heading) && c.heading >= 0 ? c.heading : 0,
            accuracy: c.accuracy || 20,
            source: 'gps'
          };
          this._setModeChip('LIVE GPS', '');
          this._hideGpsFallbackBar();
          this._onPositionUpdated(this.currentPos);
          this._centerMap(c.latitude, c.longitude, 16);
          if (this.destinationQuery) {
            this.planAndStartNavigation(this.destinationQuery);
          } else {
            this._loadNearbyLandmarksAroundRoute().catch(() => {});
          }
        },
        (err) => {
          const code = err && err.code;
          const reason = code === 1
            ? 'GPS permission denied — allow location in browser settings or use Nellore Dataset.'
            : (code === 3 ? 'GPS timed out — use Nellore Dataset or Tap Map Start.' : 'GPS signal unavailable — use Nellore Dataset or Tap Map Start.');
          this._setModeChip('NO GPS', 'warn');
          this._showGpsFallbackBar(reason);
          this.speechQueue.enqueue({ text: reason, tier: TIER.NAV, tag: 'ROUTE' });
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
      );
    }

    _getCombinedDatasetPool() {
      const out = [];
      if (Array.isArray(this.nelloreFullPlaces) && this.nelloreFullPlaces.length > 0) {
        out.push(...this.nelloreFullPlaces);
      }
      if (this.spatialService && Array.isArray(this.spatialService._allLandmarks) && this.spatialService._allLandmarks.length > 0) {
        out.push(...this.spatialService._allLandmarks);
      }
      return out;
    }

    async _loadNelloreFullPlaces() {
      try {
        const res = await fetch('/spatial-datasets/nellore-full-places.json.gz');
        if (!res.ok) return;
        const buf = new Uint8Array(await res.arrayBuffer());
        let jsonText = '';
        if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b && typeof DecompressionStream === 'function') {
          const ds = new DecompressionStream('gzip');
          const stream = new Blob([buf]).stream().pipeThrough(ds);
          const reader = stream.getReader();
          const chunks = [];
          let total = 0;
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            chunks.push(value);
            total += value.byteLength;
          }
          const merged = new Uint8Array(total);
          let off = 0;
          for (const ch of chunks) { merged.set(ch, off); off += ch.byteLength; }
          jsonText = new TextDecoder('utf-8').decode(merged);
        } else {
          jsonText = new TextDecoder('utf-8').decode(buf);
        }
        const parsed = JSON.parse(jsonText);
        if (parsed && Array.isArray(parsed.landmarks)) {
          this.nelloreFullPlaces = parsed.landmarks;
        }
      } catch (e) {
        // Non-fatal: regional IndexedDB packs & online Nominatim still work
      }
    }

    async _initSpatialService() {
      this._setDatasetPill('Dataset: …');
      const fullPromise = this._loadNelloreFullPlaces();
      try {
        const SvcMod = root.ArgusSpatialAwarenessService;
        if (SvcMod && typeof SvcMod.SpatialAwarenessService === 'function') {
          this.spatialService = new SvcMod.SpatialAwarenessService({
            storage: null
          });
          await Promise.all([
            this.spatialService.reloadInstalledDatasets(),
            fullPromise
          ]);
          const totalNow = this._getCombinedDatasetPool().length;
          if (this.spatialService._loadedLandmarkCount === 0 && typeof this.spatialService.autoProvisionFromCatalog === 'function') {
            await this.spatialService.autoProvisionFromCatalog('/spatial-datasets/manifest.json', ['nellore-ap-in']);
          }
          this._setDatasetPill(`Dataset: ${(this._getCombinedDatasetPool().length || totalNow).toLocaleString()}`);
          // Load AP + nearby states in background without blocking initial Nellore lookup
          this._provisionRemainingDatasetsInBackground();
        } else {
          await fullPromise;
          this._setDatasetPill(this.nelloreFullPlaces.length > 0 ? `Dataset: ${this.nelloreFullPlaces.length.toLocaleString()}` : 'Dataset: N/A');
        }
      } catch (e) {
        this.spatialService = null;
        await fullPromise;
        this._setDatasetPill(this.nelloreFullPlaces.length > 0 ? `Dataset: ${this.nelloreFullPlaces.length.toLocaleString()}` : 'Dataset: Error');
      }
      // Initialize real PathGuide Pro / NightVisionCore engine for simultaneous low-light boost
      try {
        if (typeof root.NightVisionCore === 'function' && !this.nightVisionCore) {
          this.nightVisionCore = new root.NightVisionCore({
            mode: 'AUTO',
            onSpeechAnnounce: (msg) => {
              if (!msg) return;
              this.speechQueue.enqueue({
                text: msg,
                tier: TIER.NAV,
                tag: 'PATHGUIDE',
                dedupeKey: `nv-${msg.slice(0, 20)}`,
                cooldownMs: 25000
              });
            }
          });
        }
      } catch (e) {
        this.nightVisionCore = null;
      }
    }

    _provisionRemainingDatasetsInBackground() {
      if (this._datasetBgLoading || !this.spatialService || typeof this.spatialService.autoProvisionFromCatalog !== 'function') return;
      this._datasetBgLoading = true;
      const packs = ['andhra-pradesh-in', 'telangana-in', 'tamil-nadu-in', 'karnataka-in', 'kerala-in'];
      Promise.resolve().then(async () => {
        for (const packId of packs) {
          try {
            await this.spatialService.autoProvisionFromCatalog('/spatial-datasets/manifest.json', [packId]);
            if (this.spatialService._loadedLandmarkCount > 0) {
              this._setDatasetPill(`Dataset: ${this.spatialService._loadedLandmarkCount.toLocaleString()}`);
            }
          } catch (e) {}
        }
        this._datasetBgLoading = false;
      });
    }

    _browserSpeak(text, done) {
      if (typeof window === 'undefined' || !window.speechSynthesis || !this.voiceEnabled) {
        done();
        return;
      }
      try {
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = this.lang === 'te' ? 'te-IN' : (this.lang === 'hi' ? 'hi-IN' : 'en-IN');
        utter.rate = 1.02;
        let finished = false;
        const finish = () => {
          if (!finished) {
            finished = true;
            done();
          }
        };
        const safetyTimer = setTimeout(finish, Math.max(4500, text.length * 90));
        utter.onend = () => {
          clearTimeout(safetyTimer);
          finish();
        };
        utter.onerror = () => {
          clearTimeout(safetyTimer);
          finish();
        };
        window.speechSynthesis.speak(utter);
      } catch (e) {
        done();
      }
    }

    _showTicker(tag, text) {
      if (!this.els['voice-ticker']) return;
      this.els['voice-ticker'].classList.remove('hidden');
      this.els['ticker-tag'].textContent = tag;
      this.els['ticker-tag'].className = 'ticker-tag ' + tag.toLowerCase();
      this.els['ticker-text'].textContent = text;
    }

    _setModeChip(label, variant) {
      if (!this.els['mode-chip']) return;
      this.els['mode-chip'].className = 'mode-chip' + (variant ? ' ' + variant : '');
      this.els['mode-chip-text'].textContent = label;
    }

    _setTurnUI(primary, secondary) {
      if (this.els['turn-primary']) this.els['turn-primary'].textContent = primary;
      if (this.els['turn-secondary']) this.els['turn-secondary'].textContent = secondary || '';
    }

    _saveLastGps(lat, lon) {
      try {
        localStorage.setItem('argus_last_gps', JSON.stringify({ lat, lon, ts: Date.now() }));
      } catch (e) {}
    }

    _loadLastGps() {
      try {
        const raw = localStorage.getItem('argus_last_gps');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Number.isFinite(parsed.lat) && Number.isFinite(parsed.lon)) {
            return { lat: parsed.lat, lon: parsed.lon, headingDeg: null, accuracy: 200, source: 'saved' };
          }
        }
      } catch (e) {}
      try {
        const sp = localStorage.getItem('argus_spatial_settings_v1');
        if (sp) {
          const parsed = JSON.parse(sp);
          if (parsed && parsed.manualLocation && Number.isFinite(parsed.manualLocation.lat) && Number.isFinite(parsed.manualLocation.lon)) {
            return { lat: parsed.manualLocation.lat, lon: parsed.manualLocation.lon, headingDeg: null, accuracy: 50, source: 'saved' };
          }
        }
      } catch (e) {}
      return null;
    }

    _startLocationTracking() {
      return new Promise((resolve) => {
        let resolved = false;
        const finish = () => {
          if (!resolved) {
            resolved = true;
            resolve(this.currentPos);
          }
        };

        this._setModeChip('GPS…', 'offline');
        const timer = setTimeout(() => {
          if (!this.currentPos) {
            const saved = this._loadLastGps();
            if (saved) {
              this.currentPos = saved;
              this._setModeChip('SAVED', 'offline');
              this._updateUserMarker(saved.lat, saved.lon, 0);
              this._centerMap(saved.lat, saved.lon, 15);
            } else {
              this._setModeChip('NO GPS', 'warn');
            }
          }
          finish();
        }, 7500);

        if (!navigator.geolocation) {
          clearTimeout(timer);
          const saved = this._loadLastGps();
          if (saved) {
            this.currentPos = saved;
            this._setModeChip('SAVED', 'offline');
            this._updateUserMarker(saved.lat, saved.lon, 0);
          } else {
            this._setModeChip('NO GPS', 'warn');
          }
          finish();
          return;
        }

        this.watchId = navigator.geolocation.watchPosition(
          (pos) => {
            clearTimeout(timer);
            const c = pos.coords;
            const acc = Number.isFinite(c.accuracy) ? Math.round(c.accuracy) : 50;
            const prev = this.currentPos;

            // Never overwrite a high-accuracy GPS fix with a wildly worse coarse fix
            if (prev && prev.source === 'gps' && acc > 250 && this._bestGpsAccuracy <= 80) {
              return;
            }
            if (acc < this._bestGpsAccuracy) {
              this._bestGpsAccuracy = acc;
            }

            let heading = Number.isFinite(c.heading) && c.heading >= 0 ? c.heading : (prev ? prev.headingDeg : 0);
            if (!Number.isFinite(heading) && prev && haversineMeters(prev.lat, prev.lon, c.latitude, c.longitude) > 3) {
              heading = computeBearingDeg(prev.lat, prev.lon, c.latitude, c.longitude);
            }

            // Only cache accurate fixes (<= 500m) so stale IP jumps never poison next startup
            if (acc <= 500) {
              this._saveLastGps(c.latitude, c.longitude);
            }

            if (!this.isSimulating) {
              const movedFromSaved = Boolean(prev && prev.source !== 'gps' && haversineMeters(prev.lat, prev.lon, c.latitude, c.longitude) > 60);
              const muchSharperFix = Boolean(this._lastRoutedGpsAccuracy > 150 && acc <= 150);
              this.currentPos = {
                lat: c.latitude,
                lon: c.longitude,
                headingDeg: Number.isFinite(heading) ? heading : 0,
                accuracy: acc,
                source: 'gps'
              };
              this._setModeChip(`GPS ±${acc}m`, acc > 250 ? 'offline' : '');
              this._hideGpsFallbackBar();
              this._onPositionUpdated(this.currentPos);
              if (this.navActive && this.destinationQuery && (movedFromSaved || muchSharperFix)) {
                this._lastRoutedGpsAccuracy = acc;
                this.planAndStartNavigation(this.destinationQuery);
              }
            }
            finish();
          },
          () => {
            clearTimeout(timer);
            if (!this.currentPos) {
              const saved = this._loadLastGps();
              if (saved) {
                this.currentPos = saved;
                this._setModeChip('SAVED', 'offline');
                this._updateUserMarker(saved.lat, saved.lon, 0);
                this._centerMap(saved.lat, saved.lon, 15);
              } else {
                this._setModeChip('NO GPS', 'warn');
              }
            }
            finish();
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
        );
      });
    }

    async planAndStartNavigation(rawQuery, options = {}) {
      const cleaned = normalizeDestinationQuery(rawQuery);
      if (!cleaned) return;
      this.destinationQuery = cleaned;
      if (this.els['dest-input']) this.els['dest-input'].value = cleaned;

      this.stopSimulation();
      this.arrived = false;
      this.announcedLandmarkState.clear();
      this._setTurnUI(`Searching "${cleaned}"…`, 'Checking offline datasets & live map…');

      if (!this.currentPos) {
        const saved = this._loadLastGps();
        if (saved) {
          this.currentPos = saved;
          this._setModeChip('SAVED', 'offline');
        }
      }

      // Ensure initial dataset load has settled before searching
      if (this._spatialInitPromise) {
        await this._spatialInitPromise;
      }

      if (!this.currentPos) {
        const msg = this.lang === 'te'
          ? 'మీ ప్రస్తుత లొకేషన్ దొరకలేదు. GPS అనుమతి ఇవ్వండి లేదా డేటాసెట్ ప్రారంభ పాయింట్ ఎంచుకోండి.'
          : (this.lang === 'hi' ? 'वर्तमान लोकेशन नहीं मिली। GPS अनुमति दें या डेटासेट स्टार्ट चुनें।' : 'No GPS fix yet. Tap Retry GPS, Use Nellore Dataset, or Tap Map Start to build your route.');
        this._setTurnUI('Choose start location', msg);
        this._showGpsFallbackBar('No GPS fix yet — tap Retry GPS, Use Nellore Dataset, or Tap Map Start.');
        this.speechQueue.enqueue({ text: msg, tier: TIER.NAV, tag: 'ROUTE', dedupeKey: 'no-gps', cooldownMs: 5000 });
        return;
      }

      // 0. Direct suggestion selected from dataset autocomplete
      let target = options.directTarget && Number.isFinite(options.directTarget.lat)
        ? {
            id: options.directTarget.id,
            name: options.directTarget.name || cleaned,
            lat: options.directTarget.lat,
            lon: options.directTarget.lon,
            category: options.directTarget.category || 'landmark',
            source: 'offline-osm'
          }
        : null;

      // 1. Compass direction shortcut (e.g. "north", "east")
      const compass = parseCompassDirection(cleaned);
      if (!target && compass && cleaned.split(/\s+/).length <= 2) {
        const destPt = destinationPoint(this.currentPos.lat, this.currentPos.lon, compass.bearingDeg, 1000);
        target = {
          name: `${compass.key.charAt(0).toUpperCase() + compass.key.slice(1)} (1 km)`,
          lat: destPt.lat,
          lon: destPt.lon,
          category: 'landmark'
        };
      }

      // 2. Search complete local Nellore + loaded offline OSM packs strictly within 50km
      // (unless user explicitly typed another city name — prevents 572km jumps to Kerala/Bengaluru!)
      const hasExplicitCity = EXPLICIT_CITY_RE.test(cleaned);
      const localPool = this._getCombinedDatasetPool();
      if (!target && localPool.length > 0) {
        const localHits = searchDatasetLandmarks(
          localPool,
          cleaned,
          this.currentPos,
          1,
          { maxDistanceMeters: hasExplicitCity ? Infinity : 50000 }
        );
        if (localHits.length > 0 && (localHits[0].score >= 58 || localHits[0].distMeters <= 15000)) {
          const found = localHits[0];
          target = {
            id: found.id,
            name: found.name || cleaned,
            lat: found.lat,
            lon: found.lon,
            category: found.category || 'landmark',
            source: 'offline-osm'
          };
        }
      }

      // 3. Online OpenStreetMap Nominatim geocoding: PASS 1 strict local box (~44km around user GPS),
      // so ANY new college/shop/street in Nellore resolves accurately instead of picking a distant state!
      if (!target && navigator.onLine !== false) {
        target = await this._geocodeNominatim(cleaned, this.currentPos.lat, this.currentPos.lon, { bounded: !hasExplicitCity });
      }

      // 4. Only if strict local Nominatim found nothing, try an offline match within 50km even with partial score
      if (!target && localPool.length > 0 && !hasExplicitCity) {
        const nearbyPartial = searchDatasetLandmarks(localPool, cleaned, this.currentPos, 1, { maxDistanceMeters: 50000 });
        if (nearbyPartial.length > 0 && nearbyPartial[0].score >= 40) {
          target = {
            id: nearbyPartial[0].id,
            name: nearbyPartial[0].name || cleaned,
            lat: nearbyPartial[0].lat,
            lon: nearbyPartial[0].lon,
            category: nearbyPartial[0].category || 'landmark',
            source: 'offline-osm'
          };
        }
      }

      // Track accuracy used for this route so sharper GPS fix auto-refines it
      this._lastRoutedGpsAccuracy = Number.isFinite(this.currentPos.accuracy) ? this.currentPos.accuracy : Infinity;

      if (!target) {
        const msg = this.lang === 'te'
          ? `"${cleaned}" లొకేషన్ దొరకలేదు. వేరే పేరు ప్రయత్నించండి.`
          : (this.lang === 'hi' ? `"${cleaned}" नहीं मिला। कृपया दूसरा स्थान नाम आज़माएं।` : `I could not find "${cleaned}" nearby. Try a specific name like "Nellore Railway Station" or "Apollo Hospital".`);
        this._setTurnUI('Destination not found', msg);
        this.speechQueue.enqueue({ text: msg, tier: TIER.NAV, tag: 'ROUTE' });
        return;
      }

      this.routeTarget = target;
      this.navActive = true;

      // Build walking route (OSRM street route when online, straight line when offline)
      const routeData = await this._fetchWalkingRoute(this.currentPos, target);
      this.routePoints = routeData.points;
      const cum = buildCumulativeDistances(this.routePoints);
      this.routeCumDist = cum.cumulative;
      this.routeTotalDist = cum.totalMeters;
      this.routeSteps = routeData.steps;
      this.isRealStreetRoute = routeData.isRealStreet;

      this._drawRouteOnMap();

      // Load nearby landmarks along the route (offline IndexedDB first, Overpass fallback online)
      await this._loadNearbyLandmarksAroundRoute();

      const startDist = formatDistanceText(this.routeTotalDist, this.lang);
      const eta = formatEtaText(this.routeTotalDist, this.lang);
      const firstInstruction = this.routeSteps.length > 0 ? this.routeSteps[0].instruction : `Head toward ${target.name}`;

      this._setTurnUI(firstInstruction, `${target.name} • ${startDist} (${eta})${this.isRealStreetRoute ? '' : ' • Straight path'}`);
      this._updateMetricsUI(this.routeTotalDist);

      const startMsg = this.lang === 'te'
        ? `${target.name} కు నావిగేషన్ ప్రారంభమైంది. దూరం ${startDist}. ${firstInstruction}`
        : (this.lang === 'hi' ? `${target.name} के लिए नेविगेशन शुरू हुआ। दूरी ${startDist}। ${firstInstruction}` : `Starting navigation to ${target.name}. Distance ${startDist}, about ${eta}. ${firstInstruction}. Nearby landmarks and obstacle guard are active.`);
      this.speechQueue.enqueue({ text: startMsg, tier: TIER.NAV, tag: 'ROUTE' });

      if (options.autoSimulate) {
        this.startSimulation();
      }
    }

    async _geocodeNominatim(query, nearLat, nearLon, opts = {}) {
      const bounded = opts.bounded !== false;
      const runPass = async (isBounded) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        try {
          const delta = isBounded ? 0.40 : 1.0;
          const viewbox = `${(nearLon - delta).toFixed(4)},${(nearLat + delta).toFixed(4)},${(nearLon + delta).toFixed(4)},${(nearLat - delta).toFixed(4)}`;
          const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&viewbox=${encodeURIComponent(viewbox)}&bounded=${isBounded ? 1 : 0}&q=${encodeURIComponent(query)}`;
          const res = await fetch(url, {
            signal: controller.signal,
            headers: { Accept: 'application/json' }
          });
          if (!res.ok) return null;
          const items = await res.json();
          if (!Array.isArray(items) || items.length === 0) return null;

          let best = null;
          let bestDist = Infinity;
          for (const item of items) {
            const lat = parseFloat(item.lat);
            const lon = parseFloat(item.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
            const d = haversineMeters(nearLat, nearLon, lat, lon);
            if (isBounded && d > 55000) continue;
            if (d < bestDist) {
              bestDist = d;
              best = {
                id: `nom-${item.place_id}`,
                name: (item.name || item.display_name.split(',')[0] || query).trim(),
                lat,
                lon,
                category: item.type || 'landmark',
                source: 'nominatim'
              };
            }
          }
          return best;
        } catch (e) {
          return null;
        } finally {
          clearTimeout(timer);
        }
      };

      const strictLocal = await runPass(bounded);
      if (strictLocal) return strictLocal;
      // Only fall back to wider search when user explicitly asked for another city
      if (!bounded) return null;
      return runPass(false);
    }

    async _fetchWalkingRoute(start, target) {
      if (navigator.onLine !== false) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        try {
          const url = `https://router.project-osrm.org/route/v1/foot/${start.lon.toFixed(6)},${start.lat.toFixed(6)};${target.lon.toFixed(6)},${target.lat.toFixed(6)}?overview=full&geometries=geojson&steps=true`;
          const res = await fetch(url, { signal: controller.signal });
          if (res.ok) {
            const data = await res.json();
            const route = data && data.routes && data.routes[0];
            if (route && route.geometry && Array.isArray(route.geometry.coordinates) && route.geometry.coordinates.length >= 2) {
              const points = route.geometry.coordinates.map(([lon, lat]) => ({ lat, lon }));
              const steps = [];
              if (route.legs && route.legs[0] && Array.isArray(route.legs[0].steps)) {
                for (const s of route.legs[0].steps) {
                  const loc = s.maneuver && Array.isArray(s.maneuver.location) ? s.maneuver.location : null;
                  if (!loc) continue;
                  steps.push({
                    lat: loc[1],
                    lon: loc[0],
                    instruction: buildManeuverInstruction(s, this.lang),
                    announcedFar: false,
                    announcedNear: false,
                    type: s.maneuver.type || ''
                  });
                }
              }
              return { points, steps, isRealStreet: true };
            }
          }
        } catch (e) {
          // Fall through cleanly to straight-line route
        } finally {
          clearTimeout(timer);
        }
      }

      // Honest straight-line fallback when offline
      const points = [];
      const segments = 12;
      for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        points.push({
          lat: start.lat + (target.lat - start.lat) * t,
          lon: start.lon + (target.lon - start.lon) * t
        });
      }
      const bearing = computeBearingDeg(start.lat, start.lon, target.lat, target.lon);
      const dirText = relativeDirectionFromBearing(bearing, null, this.lang);
      return {
        points,
        steps: [
          {
            lat: start.lat,
            lon: start.lon,
            instruction: `Head ${dirText} toward ${target.name}`,
            announcedFar: true,
            announcedNear: true,
            type: 'depart'
          },
          {
            lat: target.lat,
            lon: target.lon,
            instruction: `Arrive at ${target.name}`,
            announcedFar: false,
            announcedNear: false,
            type: 'arrive'
          }
        ],
        isRealStreet: false
      };
    }

    async _loadNearbyLandmarksAroundRoute() {
      // ALWAYS anchor landmark lookup around the user's active location — never jump to a 300km midpoint!
      const anchor = this.currentPos || (this.routePoints && this.routePoints[0]) || null;
      if (!anchor) return;

      let loaded = [];
      const radiusM = this.routeTotalDist > 0 && this.routeTotalDist <= 20000
        ? Math.max(1200, Math.min(3500, this.routeTotalDist * 0.75 + 500))
        : 2200;

      // 1. Complete Nellore local pack + IndexedDB regional packs around user's active area
      const pool = this._getCombinedDatasetPool();
      if (pool.length > 0) {
        const near = [];
        const seen = new Set();
        for (let i = 0; i < pool.length; i++) {
          const lm = pool[i];
          if (!lm || !Number.isFinite(lm.lat) || !Number.isFinite(lm.lon)) continue;
          // Fast bounding filter before haversine
          if (Math.abs(lm.lat - anchor.lat) > 0.04 || Math.abs(lm.lon - anchor.lon) > 0.04) continue;
          const d = haversineMeters(anchor.lat, anchor.lon, lm.lat, lm.lon);
          if (d > radiusM) continue;
          const key = `${String(lm.name || '').toLowerCase()}|${Math.round(lm.lat * 1000)}|${Math.round(lm.lon * 1000)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          near.push({
            id: lm.id,
            name: lm.name || String(lm.category || 'landmark').replace(/_/g, ' '),
            category: lm.category || 'landmark',
            lat: lm.lat,
            lon: lm.lon,
            _d: d
          });
        }
        near.sort((a, b) => a._d - b._d);
        loaded = near.slice(0, 50).map(({ _d, ...rest }) => rest);
      }

      // 2. Online Overpass API fallback when no offline landmarks found near user
      if (loaded.length === 0 && navigator.onLine !== false) {
        loaded = await this._fetchOverpassLandmarks(anchor.lat, anchor.lon, Math.round(radiusM));
      }

      this.nearbyLandmarks = loaded;
      if (this.els['metric-landmarks']) {
        this.els['metric-landmarks'].textContent = String(loaded.length);
      }
      this._drawLandmarkMarkers();
      this._evaluateNearbyLandmarks(anchor);
    }

    async _fetchOverpassLandmarks(lat, lon, radiusM) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const query = `[out:json][timeout:6];(
          node["amenity"~"^(hospital|clinic|pharmacy|school|college|police|bank|atm|fuel|bus_station|toilets)$"](around:${radiusM},${lat.toFixed(5)},${lon.toFixed(5)});
          node["highway"~"^(bus_stop|traffic_signals|crossing)$"](around:${radiusM},${lat.toFixed(5)},${lon.toFixed(5)});
          node["railway"="station"](around:${radiusM},${lat.toFixed(5)},${lon.toFixed(5)});
        );out body 45;`;
        const res = await fetch('https://overpass-api.de/api/interpreter', {
          method: 'POST',
          body: 'data=' + encodeURIComponent(query),
          signal: controller.signal,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });
        if (!res.ok) return [];
        const data = await res.json();
        if (!data || !Array.isArray(data.elements)) return [];
        return data.elements
          .filter((el) => Number.isFinite(el.lat) && Number.isFinite(el.lon))
          .map((el) => {
            const tags = el.tags || {};
            const cat =
              tags.railway === 'station' ? 'railway_station' :
              tags.highway === 'bus_stop' ? 'bus_stop' :
              tags.highway === 'traffic_signals' ? 'traffic_signal' :
              tags.highway === 'crossing' ? 'pedestrian_crossing' :
              tags.amenity === 'bus_station' ? 'bus_stop' :
              tags.amenity === 'toilets' ? 'public_toilet' :
              tags.amenity === 'bank' || tags.amenity === 'atm' ? 'bank_atm' :
              tags.amenity === 'police' ? 'police_station' :
              tags.amenity === 'college' ? 'college_university' :
              tags.amenity || 'landmark';
            return {
              id: `ovp-${el.id}`,
              name: tags.name || cat.replace(/_/g, ' '),
              category: cat,
              lat: el.lat,
              lon: el.lon
            };
          });
      } catch (e) {
        return [];
      } finally {
        clearTimeout(timer);
      }
    }

    _drawRouteOnMap() {
      if (this.useCanvasMap || !this.map || !root.maplibregl) {
        this._renderOfflineCanvasMap();
        return;
      }
      if (!this.mapLoaded) {
        this.pendingRouteDraw = true;
        return;
      }

      this._ensureMapRouteLayers();
      const coords = this.routePoints.map((p) => [p.lon, p.lat]);
      const traveledSrc = this.map.getSource('argus-traveled');
      const remainingSrc = this.map.getSource('argus-remaining');
      if (traveledSrc) traveledSrc.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} });
      if (remainingSrc) remainingSrc.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} });

      if (this.destMarker) {
        this.destMarker.remove();
        this.destMarker = null;
      }
      if (this.routeTarget) {
        const el = document.createElement('div');
        el.className = 'dest-pin-root';
        el.innerHTML = `<div class="dest-pin-head"><div class="dest-pin-dot"></div></div><div class="dest-pin-shadow"></div>`;
        el.title = this.routeTarget.name;
        this.destMarker = new root.maplibregl.Marker({ element: el, anchor: 'bottom' })
          .setLngLat([this.routeTarget.lon, this.routeTarget.lat])
          .addTo(this.map);
      }

      this._updateUserMarker(this.currentPos.lat, this.currentPos.lon, this.currentPos.headingDeg || 0);

      try {
        const bounds = new root.maplibregl.LngLatBounds();
        for (const c of coords) bounds.extend(c);
        this.map.fitBounds(bounds, {
          padding: { top: 120, bottom: 300, left: 45, right: 45 },
          maxZoom: 17,
          pitch: 42,
          duration: 700
        });
        this.hasCenteredOnce = true;
      } catch (e) {}
    }

    _drawLandmarkMarkers() {
      if (this.useCanvasMap || !this.map || !root.maplibregl) {
        this._renderOfflineCanvasMap();
        return;
      }
      if (!this.mapLoaded) {
        this.pendingLandmarkDraw = true;
        return;
      }
      for (const m of this.landmarkMarkers.values()) {
        m.remove();
      }
      this.landmarkMarkers.clear();

      for (const lm of this.nearbyLandmarks) {
        const emoji = CATEGORY_EMOJI[lm.category] || '📍';
        const el = document.createElement('div');
        el.className = 'lm-dot-chip';
        el.id = `lm-chip-${lm.id}`;
        el.textContent = emoji;
        el.title = lm.name;
        const marker = new root.maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([lm.lon, lm.lat])
          .addTo(this.map);
        this.landmarkMarkers.set(lm.id, marker);
      }
    }

    _updateUserMarker(lat, lon, headingDeg) {
      if (this.useCanvasMap || !this.map || !root.maplibregl) {
        this._renderOfflineCanvasMap();
        return;
      }
      if (!this.userMarker) {
        const wrap = document.createElement('div');
        wrap.className = 'argus-user-marker-wrap';
        wrap.innerHTML = createBlindUserAvatarHtml(headingDeg);
        this.userMarker = new root.maplibregl.Marker({ element: wrap, anchor: 'center' })
          .setLngLat([lon, lat])
          .addTo(this.map);
      } else {
        this.userMarker.setLngLat([lon, lat]);
        const el = this.userMarker.getElement();
        if (el) {
          const cone = el.querySelector('.user-heading-cone');
          if (cone) cone.style.transform = `rotate(${Math.round(headingDeg || 0)}deg)`;
        }
      }
    }

    _centerMap(lat, lon, zoom) {
      if (!this.map) return;
      try {
        const opts = { center: [lon, lat], duration: 400 };
        if (zoom) opts.zoom = zoom;
        if (this.isSimulating && this.currentPos && Number.isFinite(this.currentPos.headingDeg)) {
          opts.bearing = this.currentPos.headingDeg;
          opts.pitch = 50;
        }
        this.map.easeTo(opts);
      } catch (e) {}
    }

    _renderOfflineCanvasMap() {
      const canvas = this.els['offline-map-canvas'];
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Subtle radar grid
      ctx.strokeStyle = 'rgba(24,24,27,0.06)';
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 48) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      }
      for (let y = 0; y < h; y += 48) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      }

      const pts = [];
      if (this.currentPos) pts.push(this.currentPos);
      if (this.routeTarget) pts.push(this.routeTarget);
      for (const p of this.routePoints) pts.push(p);
      if (pts.length === 0) return;

      let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
      for (const p of pts) {
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        if (p.lon < minLon) minLon = p.lon;
        if (p.lon > maxLon) maxLon = p.lon;
      }
      const latPad = Math.max(0.002, (maxLat - minLat) * 0.25);
      const lonPad = Math.max(0.002, (maxLon - minLon) * 0.25);
      minLat -= latPad; maxLat += latPad; minLon -= lonPad; maxLon += lonPad;

      const usableH = Math.max(160, h - 380);
      const project = (lat, lon) => ({
        x: 40 + ((lon - minLon) / (maxLon - minLon)) * (w - 80),
        y: 110 + (1 - (lat - minLat) / (maxLat - minLat)) * usableH
      });

      // Draw nearby landmarks
      for (const lm of this.nearbyLandmarks) {
        const pt = project(lm.lat, lm.lon);
        ctx.fillStyle = '#2563eb';
        ctx.beginPath(); ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2); ctx.fill();
      }

      // Draw route
      if (this.routePoints.length >= 2) {
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        this.routePoints.forEach((p, idx) => {
          const pt = project(p.lat, p.lon);
          if (idx === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        });
        ctx.stroke();
      }

      // Draw destination
      if (this.routeTarget) {
        const dp = project(this.routeTarget.lat, this.routeTarget.lon);
        ctx.fillStyle = '#dc2626';
        ctx.beginPath(); ctx.arc(dp.x, dp.y, 10, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3; ctx.stroke();
        ctx.fillStyle = '#18181b';
        ctx.font = '700 12px Inter, sans-serif';
        ctx.fillText(this.routeTarget.name, dp.x + 14, dp.y + 4);
      }

      // Draw user avatar dot
      if (this.currentPos) {
        const up = project(this.currentPos.lat, this.currentPos.lon);
        ctx.fillStyle = 'rgba(234,88,12,0.22)';
        ctx.beginPath(); ctx.arc(up.x, up.y, 20, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#18181b';
        ctx.beginPath(); ctx.arc(up.x, up.y, 10, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3; ctx.stroke();
      }
    }

    _onPositionUpdated(pos, simSegmentIdx = null) {
      this._updateUserMarker(pos.lat, pos.lon, pos.headingDeg || 0);
      if (this.followUser) {
        this._centerMap(pos.lat, pos.lon);
      }

      if (!this.navActive || !this.routeTarget) {
        this._evaluateNearbyLandmarks(pos);
        return;
      }

      // Update remaining vs traveled route line visually
      if (!this.useCanvasMap && this.mapLoaded && this.routePoints.length >= 2 && simSegmentIdx !== null) {
        const traveled = this.routePoints.slice(0, simSegmentIdx + 1).map((p) => [p.lon, p.lat]);
        traveled.push([pos.lon, pos.lat]);
        const remaining = [[pos.lon, pos.lat], ...this.routePoints.slice(simSegmentIdx + 1).map((p) => [p.lon, p.lat])];
        const traveledSrc = this.map.getSource('argus-traveled');
        const remainingSrc = this.map.getSource('argus-remaining');
        if (traveledSrc) traveledSrc.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: traveled }, properties: {} });
        if (remainingSrc) remainingSrc.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: remaining }, properties: {} });
      }

      const distToDest = simSegmentIdx !== null
        ? Math.max(0, this.routeTotalDist - this.simDistanceMeters)
        : haversineMeters(pos.lat, pos.lon, this.routeTarget.lat, this.routeTarget.lon);

      this._updateMetricsUI(distToDest);

      // Arrival check (<= 25m)
      if (!this.arrived && distToDest <= 25) {
        this.arrived = true;
        this.stopSimulation();
        const arriveMsg = this.lang === 'te'
          ? `మీరు ${this.routeTarget.name} కు చేరుకున్నారు.`
          : (this.lang === 'hi' ? `आप ${this.routeTarget.name} पर पहुँच गए हैं।` : `You have arrived at ${this.routeTarget.name}.`);
        this._setTurnUI(`Arrived at ${this.routeTarget.name}`, 'Navigation complete');
        this.speechQueue.enqueue({ text: arriveMsg, tier: TIER.NAV, tag: 'ROUTE' });
        return;
      }

      // Check upcoming turn instructions
      this._evaluateTurnSteps(pos);

      // Simultaneously evaluate nearby landmarks along the route!
      this._evaluateNearbyLandmarks(pos);
    }

    _updateMetricsUI(distMeters) {
      if (this.els['metric-distance']) {
        this.els['metric-distance'].textContent = formatDistanceText(distMeters, this.lang);
      }
      if (this.els['metric-eta']) {
        this.els['metric-eta'].textContent = formatEtaText(distMeters, this.lang);
      }
    }

    _evaluateTurnSteps(pos) {
      for (const step of this.routeSteps) {
        if (step.type === 'arrive') continue;
        const d = haversineMeters(pos.lat, pos.lon, step.lat, step.lon);
        if (!step.announcedFar && d <= 120 && d > 40) {
          step.announcedFar = true;
          const distStr = formatDistanceText(d, this.lang);
          const msg = `In ${distStr}, ${step.instruction}.`;
          this._setTurnUI(step.instruction, `In ${distStr} • toward ${this.routeTarget ? this.routeTarget.name : ''}`);
          this.speechQueue.enqueue({ text: msg, tier: TIER.NAV, tag: 'ROUTE', dedupeKey: `step-far-${step.instruction}-${step.lat}`, cooldownMs: 25000 });
          break;
        }
        if (!step.announcedNear && d <= 35 && d > 8) {
          step.announcedNear = true;
          this._setTurnUI(step.instruction, `Now • toward ${this.routeTarget ? this.routeTarget.name : ''}`);
          this.speechQueue.enqueue({ text: step.instruction, tier: TIER.NAV, tag: 'ROUTE', dedupeKey: `step-near-${step.instruction}-${step.lat}`, cooldownMs: 25000 });
          break;
        }
      }
    }

    _evaluateNearbyLandmarks(pos) {
      if (!this.nearbyLandmarks || this.nearbyLandmarks.length === 0) return;

      let closest = null;
      let closestDist = Infinity;

      for (const lm of this.nearbyLandmarks) {
        const d = haversineMeters(pos.lat, pos.lon, lm.lat, lm.lon);
        if (d < closestDist) {
          closestDist = d;
          closest = lm;
        }
        if (d <= 280) {
          const threshold = d <= 75 ? 75 : (d <= 150 ? 150 : 280);
          const prevTh = this.announcedLandmarkState.get(lm.id);
          if (prevTh === undefined || threshold < prevTh) {
            this.announcedLandmarkState.set(lm.id, threshold);
            const bearing = computeBearingDeg(pos.lat, pos.lon, lm.lat, lm.lon);
            const relDir = relativeDirectionFromBearing(bearing, pos.headingDeg, this.lang);
            const speech = formatLandmarkSpeech(lm, d, relDir, this.lang);
            if (this.els['feed-landmark-text']) {
              this.els['feed-landmark-text'].textContent = `${CATEGORY_EMOJI[lm.category] || '📍'} ${speech}`;
            }
            const chip = document.getElementById(`lm-chip-${lm.id}`);
            if (chip) chip.classList.add('announced');

            if (this.landmarkVoiceEnabled) {
              this.speechQueue.enqueue({
                text: speech,
                tier: TIER.LANDMARK,
                tag: 'LANDMARK',
                dedupeKey: `lm-${lm.id}-${threshold}`,
                cooldownMs: 30000
              });
            }
            break; // One landmark per position tick to avoid chatter
          }
        }
      }

      if (closest && closestDist <= 600 && this.els['feed-landmark-text']) {
        const bearing = computeBearingDeg(pos.lat, pos.lon, closest.lat, closest.lon);
        const relDir = relativeDirectionFromBearing(bearing, pos.headingDeg, this.lang);
        const text = `${CATEGORY_EMOJI[closest.category] || '📍'} ${closest.name} (${formatDistanceText(closestDist, this.lang)} ${relDir})`;
        if (!this.announcedLandmarkState.has(closest.id)) {
          this.els['feed-landmark-text'].textContent = text;
        }
      }
    }

    /**
     * Uber / Rapido-Style Smooth Walk Preview Simulation along the actual route
     * so users can test/preview avatar movement, turns & landmarks indoors!
     */
    toggleSimulation() {
      if (this.isSimulating) {
        this.stopSimulation();
      } else {
        this.startSimulation();
      }
    }

    startSimulation() {
      if (this.routePoints.length < 2 || this.routeTotalDist < 5) {
        const msg = 'Start a destination route first, then tap Simulate Walk.';
        this.speechQueue.enqueue({ text: msg, tier: TIER.NAV, tag: 'ROUTE' });
        return;
      }
      this.isSimulating = true;
      this.arrived = false;
      this.simDistanceMeters = 0;
      this.simLastFrameTs = performance.now();
      this.followUser = true;
      this._setModeChip('DEMO WALK', 'demo');
      if (this.els['btn-simulate']) {
        this.els['btn-simulate'].classList.add('running');
        this.els['btn-simulate'].setAttribute('aria-pressed', 'true');
      }
      if (this.els['btn-simulate-label']) this.els['btn-simulate-label'].textContent = 'Stop Demo';

      // Preview speed scaled sensibly so a 1 km walk completes smoothly in ~35 seconds
      const speedMps = Math.max(8, Math.min(45, this.routeTotalDist / 35));

      const tick = (now) => {
        if (!this.isSimulating) return;
        const dt = Math.min(0.15, (now - this.simLastFrameTs) / 1000);
        this.simLastFrameTs = now;
        this.simDistanceMeters = Math.min(this.routeTotalDist, this.simDistanceMeters + speedMps * dt);
        const interp = interpolateAlongRoute(this.routePoints, this.routeCumDist, this.simDistanceMeters);
        if (interp) {
          this.currentPos = {
            lat: interp.lat,
            lon: interp.lon,
            headingDeg: interp.bearingDeg,
            accuracy: 5,
            source: 'sim'
          };
          this._onPositionUpdated(this.currentPos, interp.segmentIndex);
        }
        if (this.isSimulating && this.simDistanceMeters < this.routeTotalDist) {
          this.simRafId = requestAnimationFrame(tick);
        }
      };
      this.simRafId = requestAnimationFrame(tick);
    }

    stopSimulation() {
      this.isSimulating = false;
      if (this.simRafId) {
        cancelAnimationFrame(this.simRafId);
        this.simRafId = null;
      }
      if (this.els['btn-simulate']) {
        this.els['btn-simulate'].classList.remove('running');
        this.els['btn-simulate'].setAttribute('aria-pressed', 'false');
      }
      if (this.els['btn-simulate-label']) this.els['btn-simulate-label'].textContent = 'Simulate Walk';
      if (this.currentPos && this.currentPos.source === 'gps') {
        this._setModeChip('LIVE GPS', '');
      }
    }

    /**
     * Simultaneous Local Camera Obstacle & Person Detection (TF.js COCO-SSD).
     * Runs entirely in the browser with zero API quota usage and preempts lower-priority
     * landmark announcements when a person, vehicle, or obstacle appears ahead.
     */
    async startCameraObstacleGuard() {
      if (!this.cameraGuardEnabled) return;
      const video = this.els['obstacle-video'];
      const placeholder = this.els['pip-placeholder'];
      if (!video || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this._setGuardStatus('N/A', 'Camera unavailable', 'off');
        if (placeholder) placeholder.textContent = 'Camera unavailable';
        return;
      }

      try {
        this.cameraStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 320 }, height: { ideal: 240 } },
          audio: false
        });
        video.srcObject = this.cameraStream;
        await video.play().catch(() => {});
        if (placeholder) placeholder.classList.add('hidden');
        this._setGuardStatus('Loading', 'Loading obstacle AI…', '');
      } catch (err) {
        this._setGuardStatus('Off', 'Camera access denied', 'off');
        if (placeholder) {
          placeholder.classList.remove('hidden');
          placeholder.textContent = 'Camera off (GPS still active)';
        }
        return;
      }

      // Load COCO-SSD lazily so map rendering never waits on TF.js
      if (typeof root.cocoSsd === 'object' && root.cocoSsd && !this.cocoModel) {
        try {
          this.cocoModel = await root.cocoSsd.load({ base: 'lite_mobilenet_v2' });
          this._setGuardStatus('Active', 'Watching for people & obstacles', 'live');
          this._scheduleObstacleLoop();
        } catch (e) {
          this._setGuardStatus('Cam Only', 'Obstacle AI offline', 'off');
        }
      } else if (this.cocoModel) {
        this._setGuardStatus('Active', 'Watching for people & obstacles', 'live');
        this._scheduleObstacleLoop();
      } else {
        this._setGuardStatus('Cam Only', 'Obstacle AI unavailable offline', 'off');
      }
    }

    _scheduleObstacleLoop() {
      if (this.detectTimer) clearInterval(this.detectTimer);
      this.detectTimer = setInterval(() => this._runObstacleDetectionTick(), 900);
    }

    async _runObstacleDetectionTick() {
      if (!this.cameraGuardEnabled || !this.cocoModel || this.isDetectingFrame) return;
      const video = this.els['obstacle-video'];
      const overlay = this.els['obstacle-overlay'];
      if (!video || video.readyState < 2 || !video.videoWidth) return;

      this.isDetectingFrame = true;
      try {
        // Real PathGuide Pro / NightVisionCore luminance & adaptive gamma enhancement
        let inferenceInput = video;
        let nightActive = false;
        if (this.nightVisionCore && typeof this.nightVisionCore.processFrame === 'function') {
          const nvReport = this.nightVisionCore.processFrame(video);
          nightActive = Boolean(nvReport && nvReport.isEnhancementActive);
          if (nightActive && this.nightVisionCore.offscreenCanvas) {
            inferenceInput = this.nightVisionCore.offscreenCanvas;
          }
          if (this.els['pip-night-tag']) {
            this.els['pip-night-tag'].classList.toggle('hidden', !nightActive);
          }
        }
        const predictions = await this.cocoModel.detect(inferenceInput, 5);
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (overlay) {
          if (overlay.width !== w || overlay.height !== h) {
            overlay.width = w;
            overlay.height = h;
          }
          const ctx = overlay.getContext('2d');
          ctx.clearRect(0, 0, w, h);

          let topHazard = null;
          let topScore = 0;

          for (const p of predictions) {
            if (p.score < 0.52) continue;
            const meta = HAZARD_LABELS[p.class];
            const [x, y, bw, bh] = p.bbox;
            const isClose = (bh / h) >= 0.42 || (bw * bh) / (w * h) >= 0.22;
            const cx = x + bw / 2;
            const sector = cx < w * 0.34 ? 'left' : (cx > w * 0.66 ? 'right' : 'ahead');

            ctx.strokeStyle = (meta && meta.urgent && isClose) ? '#ef4444' : '#f97316';
            ctx.lineWidth = 3;
            ctx.strokeRect(x, y, bw, bh);
            ctx.fillStyle = (meta && meta.urgent && isClose) ? '#ef4444' : '#f97316';
            ctx.font = 'bold 12px Inter, sans-serif';
            ctx.fillText(`${p.class.toUpperCase()} ${Math.round(p.score * 100)}%`, x + 2, Math.max(12, y - 4));

            if (meta) {
              const priorityWeight = (meta.urgent ? 2 : 1) * (sector === 'ahead' ? 1.8 : 1) * (isClose ? 2 : 1) * p.score;
              if (priorityWeight > topScore) {
                topScore = priorityWeight;
                topHazard = { className: p.class, sector, isClose, urgent: meta.urgent };
              }
            }
          }

          if (topHazard) {
            const alertText = formatObstacleSpeech(topHazard.className, topHazard.sector, topHazard.isClose, this.lang);
            this._setGuardStatus(topHazard.isClose ? 'ALERT' : 'Clear', alertText, topHazard.isClose ? 'alert' : 'live');
            if (this.els['pip-alert-badge']) {
              this.els['pip-alert-badge'].textContent = `${topHazard.className.toUpperCase()} ${topHazard.sector.toUpperCase()}`;
              this.els['pip-alert-badge'].classList.remove('hidden');
            }
            if (this.els['feed-obstacle']) {
              this.els['feed-obstacle'].classList.toggle('warn', topHazard.isClose || topHazard.urgent);
            }
            // Tier 1 SAFETY preempts landmark chatter immediately!
            this.speechQueue.enqueue({
              text: alertText,
              tier: topHazard.isClose || topHazard.urgent ? TIER.SAFETY : TIER.NAV,
              tag: 'SAFETY',
              dedupeKey: `obs-${topHazard.className}-${topHazard.sector}-${topHazard.isClose ? 'c' : 'f'}`,
              cooldownMs: topHazard.isClose ? 4500 : 8000
            });
          } else {
            if (this.els['pip-alert-badge']) this.els['pip-alert-badge'].classList.add('hidden');
            if (this.els['feed-obstacle']) this.els['feed-obstacle'].classList.remove('warn');
            this._setGuardStatus('Clear', 'Path looks clear ahead', 'live');
          }
        }
      } catch (e) {
        // Ignore transient frame inference hiccups
      } finally {
        this.isDetectingFrame = false;
      }
    }

    _setGuardStatus(shortText, detailText, dotVariant) {
      if (this.els['metric-guard']) {
        this.els['metric-guard'].textContent = shortText;
        this.els['metric-guard'].className = 'metric-val metric-guard' + (dotVariant === 'alert' ? ' alert' : (dotVariant === 'live' ? ' ok' : ''));
      }
      if (this.els['feed-obstacle-text'] && detailText) {
        this.els['feed-obstacle-text'].textContent = detailText;
      }
      if (this.els['pip-status-dot']) {
        this.els['pip-status-dot'].className = 'pip-dot' + (dotVariant ? ' ' + dotVariant : '');
      }
    }

    toggleCameraGuard() {
      this.cameraGuardEnabled = !this.cameraGuardEnabled;
      const btn = this.els['btn-camera-toggle'];
      if (btn) {
        btn.classList.toggle('active', this.cameraGuardEnabled);
        btn.setAttribute('aria-pressed', String(this.cameraGuardEnabled));
        const label = btn.querySelector('span:last-child');
        if (label) label.textContent = this.cameraGuardEnabled ? 'Guard ON' : 'Guard OFF';
      }
      if (this.cameraGuardEnabled) {
        this.startCameraObstacleGuard();
      } else {
        this._stopCameraTracks();
        if (this.els['pip-placeholder']) {
          this.els['pip-placeholder'].classList.remove('hidden');
          this.els['pip-placeholder'].textContent = 'Obstacle guard paused';
        }
        if (this.els['pip-alert-badge']) this.els['pip-alert-badge'].classList.add('hidden');
        this._setGuardStatus('Off', 'Camera guard paused', 'off');
      }
    }

    _stopCameraTracks() {
      if (this.detectTimer) {
        clearInterval(this.detectTimer);
        this.detectTimer = null;
      }
      if (this.cameraStream) {
        for (const t of this.cameraStream.getTracks()) {
          try { t.stop(); } catch (e) {}
        }
        this.cameraStream = null;
      }
      if (this.els['obstacle-video']) {
        this.els['obstacle-video'].srcObject = null;
      }
    }

    _toggleDestinationMic() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) {
        this.speechQueue.enqueue({ text: 'Voice input is not supported in this browser. Type your destination above.', tier: TIER.NAV, tag: 'ROUTE' });
        return;
      }
      if (this.destRecognition) {
        try { this.destRecognition.stop(); } catch (e) {}
        this.destRecognition = null;
        if (this.els['btn-voice-dest']) this.els['btn-voice-dest'].classList.remove('listening');
        return;
      }
      const rec = new SR();
      rec.lang = this.lang === 'te' ? 'te-IN' : (this.lang === 'hi' ? 'hi-IN' : 'en-IN');
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      this.destRecognition = rec;
      if (this.els['btn-voice-dest']) this.els['btn-voice-dest'].classList.add('listening');

      rec.onresult = (e) => {
        const transcript = e.results && e.results[0] && e.results[0][0] ? e.results[0][0].transcript : '';
        if (transcript) {
          this._handleInMapVoiceCommand(transcript);
        }
      };
      rec.onend = () => {
        this.destRecognition = null;
        if (this.els['btn-voice-dest']) this.els['btn-voice-dest'].classList.remove('listening');
      };
      rec.onerror = () => {
        this.destRecognition = null;
        if (this.els['btn-voice-dest']) this.els['btn-voice-dest'].classList.remove('listening');
      };
      try { rec.start(); } catch (e) {}
    }

    _handleInMapVoiceCommand(raw) {
      const q = String(raw || '').replace(/^(?:hey\s+argus[,\s]*)/i, '').trim();
      const lower = q.toLowerCase();
      if (/\b(stop|cancel|end)\s+(?:navigation|route|walk)\b/i.test(lower)) {
        this.stopNavigation();
        return;
      }
      if (/\b(simulate|demo|preview)\s*(walk|route)?\b/i.test(lower)) {
        this.startSimulation();
        return;
      }
      if (/\b(guard|camera)\s+(off|stop|pause)\b/i.test(lower)) {
        if (this.cameraGuardEnabled) this.toggleCameraGuard();
        return;
      }
      if (/\b(guard|camera)\s+(on|start|resume)\b/i.test(lower)) {
        if (!this.cameraGuardEnabled) this.toggleCameraGuard();
        return;
      }
      if (/\bmute\b/i.test(lower)) {
        this.voiceEnabled = false;
        this.speechQueue.setMuted(true);
        return;
      }
      if (/\bunmute\b/i.test(lower)) {
        this.voiceEnabled = true;
        this.speechQueue.setMuted(false);
        this.speechQueue.enqueue({ text: 'Voice guidance resumed.', tier: TIER.NAV, tag: 'ROUTE' });
        return;
      }
      if (/\b(back|home|dashboard|hub)\b/i.test(lower)) {
        this.dispose();
        window.location.href = '../../index.html?nointro=1';
        return;
      }
      if (/\b(emergency|sos|help 112)\b/i.test(lower)) {
        this.dispose();
        window.location.href = '../../index.html?nointro=1';
        return;
      }
      const cleaned = normalizeDestinationQuery(
        q.replace(/^(?:please\s+)?(?:navigate|take\s+me|guide\s+me|go|route\s+me|directions?)\s+(?:to|towards)\s+/i, '').trim()
      );
      this.planAndStartNavigation(cleaned || q);
    }

    stopNavigation() {
      this.stopSimulation();
      this.navActive = false;
      this.routeTarget = null;
      this.routePoints = [];
      this.routeSteps = [];
      this.routeTotalDist = 0;
      if (this.map && this.mapLoaded) {
        const emptyLine = { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} };
        const traveledSrc = this.map.getSource('argus-traveled');
        const remainingSrc = this.map.getSource('argus-remaining');
        if (traveledSrc) traveledSrc.setData(emptyLine);
        if (remainingSrc) remainingSrc.setData(emptyLine);
      }
      if (this.destMarker) { this.destMarker.remove(); this.destMarker = null; }
      for (const m of this.landmarkMarkers.values()) {
        try { m.remove(); } catch (e) {}
      }
      this.landmarkMarkers.clear();
      this.nearbyLandmarks = [];
      if (this.els['metric-landmarks']) this.els['metric-landmarks'].textContent = '0';
      if (this.useCanvasMap) this._renderOfflineCanvasMap();
      this._setTurnUI('Navigation stopped', 'Enter a destination above to start a new route.');
      if (this.els['metric-distance']) this.els['metric-distance'].textContent = '—';
      if (this.els['metric-eta']) this.els['metric-eta'].textContent = '—';
      this.speechQueue.enqueue({ text: 'Navigation stopped.', tier: TIER.NAV, tag: 'ROUTE' });
    }

    dispose() {
      this.stopSimulation();
      this._stopCameraTracks();
      if (this.watchId !== null && navigator.geolocation) {
        try { navigator.geolocation.clearWatch(this.watchId); } catch (e) {}
        this.watchId = null;
      }
      if (this.destRecognition) {
        try { this.destRecognition.stop(); } catch (e) {}
        this.destRecognition = null;
      }
      this.speechQueue.clear();
    }
  }

  const exported = {
    TIER,
    haversineMeters,
    computeBearingDeg,
    roundDistance,
    formatDistanceText,
    formatEtaText,
    normalizeDestinationQuery,
    parseCompassDirection,
    relativeDirectionFromBearing,
    buildCumulativeDistances,
    interpolateAlongRoute,
    formatObstacleSpeech,
    formatLandmarkSpeech,
    buildManeuverInstruction,
    searchDatasetLandmarks,
    PrioritySpeechQueue,
    LiveNavigationApp
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  root.ArgusLiveNav = exported;

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const start = () => {
      const app = new LiveNavigationApp();
      root.argusLiveNavApp = app;
      app.init();
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start);
    } else {
      start();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
