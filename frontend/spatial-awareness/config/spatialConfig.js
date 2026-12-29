/**
 * Offline Spatial Awareness — Configuration, Feature Flag, Categories & Priorities
 * Isolated configuration preserving all existing SmartNav defaults when disabled.
 */
(function (root) {
  'use strict';

  const FEATURE_FLAG_DEFAULT = true;
  const SETTINGS_STORAGE_KEY = 'argus_spatial_awareness_settings';
  const DATASET_SCHEMA_VERSION = 1;
  const OSM_ATTRIBUTION = 'Data © OpenStreetMap contributors (ODbL)';

  /**
   * Announcement priority tiers — lower number = higher priority.
   * Existing obstacle dangers (1) and emergency SOS (2) MUST always preempt spatial landmarks.
   */
  const PRIORITY_TIERS = {
    IMMEDIATE_OBSTACLE_DANGER: 1,
    EMERGENCY_SOS: 2,
    CROSSING_TRAFFIC: 3,
    IMPORTANT_LANDMARK: 4,
    GENERAL_POI: 5
  };

  /**
   * Supported OpenStreetMap landmark categories mapped cleanly to priority tiers,
   * default announcement thresholds (metres), and localized labels.
   */
  const LANDMARK_CATEGORIES = {
    school: {
      id: 'school',
      priority: PRIORITY_TIERS.IMPORTANT_LANDMARK,
      defaultThresholds: [300, 100, 50],
      labels: { en: 'School', te: 'పాఠశాల', hi: 'स्कूल' }
    },
    college_university: {
      id: 'college_university',
      priority: PRIORITY_TIERS.IMPORTANT_LANDMARK,
      defaultThresholds: [300, 100, 50],
      labels: { en: 'College or University', te: 'కళాశాల / విశ్వవిద్యాలయం', hi: 'कॉलेज / विश्वविद्यालय' }
    },
    hospital: {
      id: 'hospital',
      priority: PRIORITY_TIERS.IMPORTANT_LANDMARK,
      defaultThresholds: [500, 300, 100, 50],
      labels: { en: 'Hospital', te: 'ఆసుపత్రి', hi: 'अस्पताल' }
    },
    clinic: {
      id: 'clinic',
      priority: PRIORITY_TIERS.IMPORTANT_LANDMARK,
      defaultThresholds: [300, 100, 50],
      labels: { en: 'Clinic', te: 'క్లినిక్', hi: 'क्लिनिक' }
    },
    pharmacy: {
      id: 'pharmacy',
      priority: PRIORITY_TIERS.GENERAL_POI,
      defaultThresholds: [200, 100, 50],
      labels: { en: 'Pharmacy', te: 'మందుల షాపు', hi: 'दवाखाना' }
    },
    bus_stop: {
      id: 'bus_stop',
      priority: PRIORITY_TIERS.IMPORTANT_LANDMARK,
      defaultThresholds: [300, 100, 50, 25],
      labels: { en: 'Bus stop', te: 'బస్ స్టాప్', hi: 'बस स्टॉप' }
    },
    railway_station: {
      id: 'railway_station',
      priority: PRIORITY_TIERS.IMPORTANT_LANDMARK,
      defaultThresholds: [500, 300, 100, 50],
      labels: { en: 'Railway station', te: 'రైల్వే స్టేషన్', hi: 'रेलवे स्टेशन' }
    },
    police_station: {
      id: 'police_station',
      priority: PRIORITY_TIERS.IMPORTANT_LANDMARK,
      defaultThresholds: [300, 100, 50],
      labels: { en: 'Police station', te: 'పోలీస్ స్టేషన్', hi: 'पुलिस स्टेशन' }
    },
    fire_station: {
      id: 'fire_station',
      priority: PRIORITY_TIERS.IMPORTANT_LANDMARK,
      defaultThresholds: [300, 100, 50],
      labels: { en: 'Fire station', te: 'అగ్నిమాపక కేంద్రం', hi: 'फायर स्टेशन' }
    },
    bank_atm: {
      id: 'bank_atm',
      priority: PRIORITY_TIERS.GENERAL_POI,
      defaultThresholds: [200, 100, 50],
      labels: { en: 'Bank or ATM', te: 'బ్యాంక్ / ఏటీఎం', hi: 'बैंक / एटीएम' }
    },
    pedestrian_crossing: {
      id: 'pedestrian_crossing',
      priority: PRIORITY_TIERS.CROSSING_TRAFFIC,
      defaultThresholds: [100, 50, 25],
      labels: { en: 'Pedestrian crossing', te: 'పాదచారుల క్రాసింగ్', hi: 'पैदल यात्री क्रॉसिंग' }
    },
    railway_crossing: {
      id: 'railway_crossing',
      priority: PRIORITY_TIERS.CROSSING_TRAFFIC,
      defaultThresholds: [200, 100, 50, 25],
      labels: { en: 'Railway crossing', te: 'రైల్వే క్రాసింగ్', hi: 'रेलवे क्रॉसिंग' }
    },
    traffic_signal: {
      id: 'traffic_signal',
      priority: PRIORITY_TIERS.CROSSING_TRAFFIC,
      defaultThresholds: [100, 50, 25],
      labels: { en: 'Traffic signal', te: 'ట్రాఫిక్ సిగ్నల్', hi: 'ट्रैफिक सिग्नल' }
    },
    public_toilet: {
      id: 'public_toilet',
      priority: PRIORITY_TIERS.GENERAL_POI,
      defaultThresholds: [200, 100, 50],
      labels: { en: 'Public toilet', te: 'ప్రజా మరుగుదొడ్డి', hi: 'सार्वजनिक शौचालय' }
    }
  };

  const PROXIMITY_THRESHOLDS_METERS = [500, 300, 200, 100, 50, 25];

  const DIRECTION_SECTORS = {
    aheadMaxDeg: 30,
    frontSideMaxDeg: 75,
    sideMaxDeg: 120
  };

  const DEFAULT_SENSOR_THRESHOLDS = {
    maxAccuracyMeters: 120,
    maxStaleAgeMs: 15000,
    minMovementDisplacementMeters: 4,
    minReliableSpeedMps: 0.55,
    maxJumpSpeedMps: 45,
    movingUpdateIntervalMs: 1500,
    stationaryUpdateIntervalMs: 6000,
    smoothingAlpha: 0.45,
    headingSmoothingAlpha: 0.35
  };

  const DEFAULT_ANNOUNCEMENT_RULES = {
    cooldownMs: 90000,
    directionChangeThresholdDeg: 40,
    maxQueueLength: 8,
    maxQueueAgeMs: 12000,
    announceBehindMaxMeters: 0, // Do not announce landmarks behind the user by default
    maxSimultaneousRadiusMeters: 500
  };

  const STORAGE_LIMITS = {
    maxCompressedPackageBytes: 120 * 1024 * 1024,   // 120 MB safety cap
    maxUncompressedDatasetBytes: 300 * 1024 * 1024, // 300 MB decompression bomb guard
    maxLandmarksPerRegion: 1500000
  };

  function getDefaultSettings() {
    return {
      featureFlagEnabled: FEATURE_FLAG_DEFAULT,
      enabled: false, // Disabled until user opts in or enables landmark awareness
      voiceEnabled: true,
      maxRadiusMeters: 300,
      enabledCategories: Object.keys(LANDMARK_CATEGORIES),
      directionSectors: { ...DIRECTION_SECTORS },
      thresholdsMeters: [...PROXIMITY_THRESHOLDS_METERS],
      cooldownMs: DEFAULT_ANNOUNCEMENT_RULES.cooldownMs,
      sensor: { ...DEFAULT_SENSOR_THRESHOLDS },
      locationMode: 'auto' // 'auto' | 'manual' | 'simulated'
    };
  }

  function loadSettings(storage = (typeof window !== 'undefined' ? window.localStorage : null)) {
    const defaults = getDefaultSettings();
    if (!storage) return defaults;
    try {
      const raw = storage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return defaults;
      const enabledCategories = Array.isArray(parsed.enabledCategories)
        ? parsed.enabledCategories.filter((c) => Object.prototype.hasOwnProperty.call(LANDMARK_CATEGORIES, c))
        : defaults.enabledCategories;
      return {
        ...defaults,
        featureFlagEnabled: parsed.featureFlagEnabled !== false,
        enabled: Boolean(parsed.enabled),
        voiceEnabled: parsed.voiceEnabled !== false,
        maxRadiusMeters: [25, 50, 100, 200, 300, 500].includes(Number(parsed.maxRadiusMeters))
          ? Number(parsed.maxRadiusMeters)
          : defaults.maxRadiusMeters,
        enabledCategories: enabledCategories.length > 0 ? enabledCategories : [],
        locationMode: ['auto', 'manual', 'simulated'].includes(parsed.locationMode)
          ? parsed.locationMode
          : defaults.locationMode
      };
    } catch (e) {
      return defaults;
    }
  }

  function saveSettings(nextSettings, storage = (typeof window !== 'undefined' ? window.localStorage : null)) {
    if (!storage) return false;
    try {
      const defaults = getDefaultSettings();
      const merged = {
        ...defaults,
        ...loadSettings(storage),
        ...(nextSettings || {})
      };
      storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({
        featureFlagEnabled: merged.featureFlagEnabled !== false,
        enabled: Boolean(merged.enabled),
        voiceEnabled: merged.voiceEnabled !== false,
        maxRadiusMeters: merged.maxRadiusMeters,
        enabledCategories: Array.isArray(merged.enabledCategories) ? merged.enabledCategories : defaults.enabledCategories,
        locationMode: merged.locationMode || 'auto'
      }));
      return true;
    } catch (e) {
      return false;
    }
  }

  const SpatialConfig = {
    FEATURE_FLAG_DEFAULT,
    SETTINGS_STORAGE_KEY,
    DATASET_SCHEMA_VERSION,
    OSM_ATTRIBUTION,
    PRIORITY_TIERS,
    LANDMARK_CATEGORIES,
    PROXIMITY_THRESHOLDS_METERS,
    DIRECTION_SECTORS,
    DEFAULT_SENSOR_THRESHOLDS,
    DEFAULT_ANNOUNCEMENT_RULES,
    STORAGE_LIMITS,
    getDefaultSettings,
    loadSettings,
    saveSettings
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SpatialConfig;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialConfig = SpatialConfig;
  }
})(typeof window !== 'undefined' ? window : globalThis);
