/**
 * OMS ISP Maps Module (Barada Network Maps Terintegrasi)
 * Mempertahankan 100% fitur peta jaringan, semua filter, layer, Area Scope, OLT/ONU,
 * Custom Marker Icons, Import/Export Excel & KMZ/KML, Draw Cable/Polygon & ODP Port Matrix.
 */
(function (global) {
  'use strict';

  const OMS = (global.OMS = global.OMS || {});

  const ASSET_CATEGORIES = ['pop', 'odc', 'odp', 'customer', 'pole'];
  const CATEGORY_PLURAL = {
    pop: 'pops',
    odc: 'odcs',
    odp: 'odps',
    customer: 'customers',
    pole: 'jointboxes',
    cable: 'cables',
  };

  const DEFAULT_ICONS = {
    pop: { emoji: '🏢', color: '#dc2626', imageDataUrl: '' },
    odc: { emoji: '🔷', color: '#2563eb', imageDataUrl: '' },
    odp: { emoji: '🟢', color: '#059669', imageDataUrl: '' },
    customer: { emoji: '👤', color: '#0284c7', imageDataUrl: '' },
    pole: { emoji: '🗼', color: '#475569', imageDataUrl: '' },
  };

  const OLT_VENDOR_PRESETS = {
    Hioso: { port: 80, ponCount: 2, protocol: 'HTTP' },
    HSGQ: { port: 23, ponCount: 8, protocol: 'Telnet' },
    'C-Data': { port: 80, ponCount: 8, protocol: 'HTTP' },
    ZTE: { port: 23, ponCount: 16, protocol: 'Telnet' },
    Huawei: { port: 443, ponCount: 8, protocol: 'HTTPS' },
    VSOL: { port: 80, ponCount: 4, protocol: 'HTTP' },
  };

  const state = {
    loaded: false,
    loadingPromise: null,
    syncTimer: null,
    map: null,
    layers: null,
    markerById: new Map(),
    searchBeacon: null,
    selectedAssetId: null,
    selectedAreaFilter: 'ALL',
    activeAssetTab: 'pop',
    pickMode: false,
    drawMode: null, // 'cable' | 'area' | 'measure' | null
    drawPoints: [],
    tempDrawLine: null,
    measurePoints: [],
    measureLine: null,
    pendingDropcoreFromOdp: null,
    lastFilteredOnus: [],
    lastImportInvalidRows: [],
    data: {
      areas: [],
      pops: [],
      odcs: [],
      odps: [],
      customers: [],
      jointboxes: [],
      cables: [],
      olts: [],
      oltOdcLinks: [],
      customMarkerIcons: {},
      pendingApprovals: [],
      auditLogs: [],
    },
    layerPrefs: {
      pop: true,
      odc: true,
      odp: true,
      customer: true,
      pole: true,
      backbone: true,
      distribution: true,
      dropcore: true,
      offlineOnly: false,
      areaPolygons: true,
      labels: true,
    },
    eventsBound: false,
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, type = 'success') {
    if (typeof global.showToast === 'function') global.showToast(msg, type);
  }

  function api(url, opts) {
    return OMS.api.apiFetch(url, opts);
  }

  function genId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function calcPolylineMeters(points = []) {
    let total = 0;
    for (let i = 1; i < points.length; i++) {
      total += haversineMeters(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
    }
    return Math.round(total);
  }

  // ==================== STATE LOAD, NORMALIZE & SYNC ====================
  function normalizeIncomingState(raw) {
    if (!raw || typeof raw !== 'object') return;
    const src = raw.ASSETS && typeof raw.ASSETS === 'object' ? raw.ASSETS : raw;

    const getArr = (k1, k2) => {
      if (Array.isArray(src[k1])) return src[k1];
      if (k2 && Array.isArray(raw[k2])) return raw[k2];
      return [];
    };

    state.data.pops = getArr('pops', 'pops');
    state.data.odcs = getArr('odcs', 'odcs');
    state.data.odps = getArr('odps', 'odps');
    state.data.customers = getArr('customers', 'customers');
    state.data.jointboxes = getArr('jointboxes', 'poles');
    if (state.data.jointboxes.length === 0 && Array.isArray(raw.poles)) {
      state.data.jointboxes = raw.poles;
    }
    state.data.cables = getArr('cables', 'cables');
    state.data.olts = Array.isArray(raw.OLT_LIST) ? raw.OLT_LIST : (Array.isArray(raw.olts) ? raw.olts : []);
    state.data.areas = Array.isArray(raw.SERVICE_AREAS) ? raw.SERVICE_AREAS : (Array.isArray(raw.areas) ? raw.areas : []);
    state.data.oltOdcLinks = Array.isArray(raw.oltOdcLinks) ? raw.oltOdcLinks : [];
    state.data.customMarkerIcons = raw.CUSTOM_MARKER_ICONS || raw.customMarkerIcons || {};
    state.data.pendingApprovals = Array.isArray(raw.PENDING_APPROVALS) ? raw.PENDING_APPROVALS : (Array.isArray(raw.pendingApprovals) ? raw.pendingApprovals : []);
    state.data.auditLogs = Array.isArray(raw.AUDIT_LOGS) ? raw.AUDIT_LOGS : (Array.isArray(raw.auditLogs) ? raw.auditLogs : []);
  }

  function buildSaveSnapshot() {
    return {
      areas: state.data.areas,
      pops: state.data.pops,
      odcs: state.data.odcs,
      odps: state.data.odps,
      customers: state.data.customers,
      jointboxes: state.data.jointboxes,
      poles: state.data.jointboxes,
      cables: state.data.cables,
      olts: state.data.olts,
      oltOdcLinks: state.data.oltOdcLinks,
      customMarkerIcons: state.data.customMarkerIcons,
      pendingApprovals: state.data.pendingApprovals,
      auditLogs: state.data.auditLogs.slice(0, 400),
    };
  }

  function scheduleSync(immediate = false) {
    const canWrite = OMS.auth.hasAnyPermission([
      'maps.customer.edit', 'maps.odp_odc.edit', 'maps.dropcore.edit',
      'maps.backbone.edit', 'maps.area.manage', 'maps.delete',
      'maps.import', 'maps.icons', 'olt.manage', 'olt.sync',
    ]);
    if (!canWrite) return;

    if (state.syncTimer) clearTimeout(state.syncTimer);
    state.syncTimer = setTimeout(async () => {
      try {
        await api('/api/state', {
          method: 'POST',
          body: JSON.stringify(buildSaveSnapshot()),
        });
      } catch (err) {
        toast(`Gagal menyinkronkan peta: ${err.message}`, 'error');
      }
    }, immediate ? 60 : 500);
  }

  function getLayerPrefsKey() {
    const u = OMS.auth.getUser()?.username || 'guest';
    return `bnm_layer_prefs_${u}`;
  }

  function loadLayerPrefs() {
    try {
      const raw = localStorage.getItem(getLayerPrefsKey());
      if (raw) Object.assign(state.layerPrefs, JSON.parse(raw));
    } catch { /* ignore */ }

    const mapIds = {
      layerPop: 'pop', layerOdc: 'odc', layerOdp: 'odp', layerCustomer: 'customer', layerPole: 'pole',
      layerBackbone: 'backbone', layerDistribution: 'distribution', layerDropcore: 'dropcore',
      layerOfflineOnly: 'offlineOnly', layerAreaPolygons: 'areaPolygons', layerLabels: 'labels',
    };
    Object.entries(mapIds).forEach(([elId, prefKey]) => {
      const cb = document.getElementById(elId);
      if (cb) cb.checked = Boolean(state.layerPrefs[prefKey]);
    });
    syncBottomHudPills();
  }

  function saveLayerPrefs() {
    try {
      localStorage.setItem(getLayerPrefsKey(), JSON.stringify(state.layerPrefs));
    } catch { /* ignore */ }
  }

  function syncBottomHudPills() {
    document.getElementById('hudBackbone')?.classList.toggle('active', Boolean(state.layerPrefs.backbone));
    document.getElementById('hudDistribution')?.classList.toggle('active', Boolean(state.layerPrefs.distribution));
    document.getElementById('hudDropcore')?.classList.toggle('active', Boolean(state.layerPrefs.dropcore));
  }

  // ==================== RBAC & AREA FILTERING (PRESERVED 100%) ====================
  function getItemAreaName(item) {
    return String(item?.area || item?.areaName || item?.areaId || '').trim();
  }

  function getAccessibleAreasList() {
    const allowed = OMS.auth.getAllowedAreas(); // null => semua wilayah
    if (!allowed) return state.data.areas;
    const set = new Set(allowed.map((a) => a.toLowerCase()));
    return state.data.areas.filter((a) => set.has(String(a.name || '').toLowerCase()) || set.has(String(a.code || '').toLowerCase()));
  }

  function getVisibleAssets(list = []) {
    const allowed = OMS.auth.getAllowedAreas();
    const allowedSet = allowed ? new Set(allowed.map((a) => a.toLowerCase())) : null;
    const selectedArea = state.selectedAreaFilter;

    return (list || []).filter((item) => {
      const aName = getItemAreaName(item);
      if (allowedSet && aName && !allowedSet.has(aName.toLowerCase())) return false;
      if (selectedArea && selectedArea !== 'ALL' && aName.toLowerCase() !== selectedArea.toLowerCase()) {
        return false;
      }
      return true;
    });
  }

  function recomputeOdpUsage() {
    const custs = state.data.customers || [];
    state.data.odps.forEach((odp) => {
      const code = String(odp.code || '').trim().toUpperCase();
      odp.usedPorts = custs.filter((c) => String(c.odpCode || '').trim().toUpperCase() === code).length;
    });
  }

  function findAssetById(id) {
    for (const cat of ASSET_CATEGORIES) {
      const key = CATEGORY_PLURAL[cat];
      const hit = (state.data[key] || []).find((x) => String(x.id) === String(id));
      if (hit) return { category: cat, item: hit };
    }
    const cable = (state.data.cables || []).find((c) => String(c.id) === String(id));
    if (cable) return { category: 'cable', item: cable };
    return null;
  }

  // ==================== MARKER RENDERING & MAP ENGINE ====================
  function getMarkerIconCfg(category) {
    return {
      ...DEFAULT_ICONS[category],
      ...(state.data.customMarkerIcons?.[category] || {}),
    };
  }

  function buildMarkerDivIcon(category, item) {
    const cfg = getMarkerIconCfg(category);
    const isOffline = category === 'customer' && /offline|los|down/i.test(String(item.status || 'Online'));
    const labelHtml = state.layerPrefs.labels
      ? `<div class="gz-marker-label">${esc(item.code || item.name)}</div>`
      : '';

    const innerHtml = cfg.imageDataUrl
      ? `<img src="${esc(cfg.imageDataUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%;" />`
      : esc(cfg.emoji || '●');

    return L.divIcon({
      className: 'leaflet-div-icon',
      iconSize: [32, 36],
      iconAnchor: [16, 16],
      html: `
        <div class="gz-marker-wrap">
          <div class="gz-marker gz-marker-${category} ${isOffline ? 'gz-marker-offline' : ''}" style="${isOffline ? '' : `background:${esc(cfg.color)};`}">
            ${innerHtml}
          </div>
          ${labelHtml}
        </div>`,
    });
  }

  function updateMarkerScaleByZoom() {
    const ws = document.getElementById('bnmMapWorkspace');
    if (!ws || !state.map) return;
    const z = state.map.getZoom();
    const scale = z <= 12 ? 0.55 : z <= 14 ? 0.75 : z <= 16 ? 0.9 : 1.0;
    ws.style.setProperty('--marker-scale', String(scale));
    const zBadge = document.getElementById('zoomLevelBadge');
    if (zBadge) zBadge.textContent = `Z:${z}`;
  }

  function syncLinkedCablesForAsset(assetCode, newLat, newLng, oldLat, oldLng) {
    if (!assetCode && oldLat == null) return;
    const cleanCode = String(assetCode || '').trim().toUpperCase();
    (state.data.cables || []).forEach((cable) => {
      if (!Array.isArray(cable.points) || cable.points.length < 2) return;
      let changed = false;
      const fromMatch = cleanCode && String(cable.fromCode || '').trim().toUpperCase() === cleanCode;
      const toMatch = cleanCode && String(cable.toCode || '').trim().toUpperCase() === cleanCode;

      if (fromMatch) {
        cable.points[0] = [newLat, newLng];
        changed = true;
      } else if (oldLat != null && haversineMeters(cable.points[0][0], cable.points[0][1], oldLat, oldLng) < 15) {
        cable.points[0] = [newLat, newLng];
        changed = true;
      }

      const lastIdx = cable.points.length - 1;
      if (toMatch) {
        cable.points[lastIdx] = [newLat, newLng];
        changed = true;
      } else if (oldLat != null && haversineMeters(cable.points[lastIdx][0], cable.points[lastIdx][1], oldLat, oldLng) < 15) {
        cable.points[lastIdx] = [newLat, newLng];
        changed = true;
      }

      if (changed) {
        cable.estLengthM = calcPolylineMeters(cable.points);
      }
    });
  }

  function setMapStatusNotice(msgHtml = '') {
    const notice = document.getElementById('mapStatusNotice');
    if (!notice) return;
    if (!msgHtml) {
      notice.classList.add('hidden');
      notice.innerHTML = '';
    } else {
      notice.innerHTML = msgHtml;
      notice.classList.remove('hidden');
    }
  }

  function initLeafletMap() {
    if (typeof L === 'undefined') {
      setMapStatusNotice(
        '<strong>Library Peta (Leaflet) belum termuat.</strong><span class="text-muted text-sm">Pastikan koneksi internet aktif lalu muat ulang halaman (Ctrl+R).</span>'
      );
      return;
    }
    setMapStatusNotice('');
    if (state.map) return;
    const el = document.getElementById('map');
    if (!el) return;

    state.map = L.map('map', {
      preferCanvas: true,
      zoomControl: true,
    }).setView([-7.669, 109.652], 13);

    if (typeof ResizeObserver !== 'undefined') {
      const ws = document.getElementById('bnmMapWorkspace');
      if (ws && !state.resizeObserver) {
        state.resizeObserver = new ResizeObserver(() => {
          if (OMS.router.getCurrentView() === 'maps-network') {
            state.map?.invalidateSize();
          }
        });
        state.resizeObserver.observe(ws);
      }
    }

    const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 20,
      attribution: '&copy; OpenStreetMap',
    });
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: '&copy; Esri Satellite',
    });
    osm.addTo(state.map);
    L.control.layers({ 'Peta Jalan (OSM)': osm, 'Satelit (Esri)': sat }, {}, { position: 'topleft' }).addTo(state.map);

    state.layers = {
      areas: L.layerGroup().addTo(state.map),
      cables: L.layerGroup().addTo(state.map),
      pops: L.layerGroup().addTo(state.map),
      odcs: L.layerGroup().addTo(state.map),
      odps: L.layerGroup().addTo(state.map),
      customers: L.layerGroup().addTo(state.map),
      poles: L.layerGroup().addTo(state.map),
    };

    state.map.on('zoomend moveend', () => {
      updateMarkerScaleByZoom();
      renderMapMarkersOnly();
    });

    state.map.on('mousemove', (e) => {
      const c = document.getElementById('cursorCoords');
      if (c) c.textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
    });

    state.map.on('click', (e) => {
      const { lat, lng } = e.latlng;
      if (state.pickMode) {
        state.pickMode = false;
        document.getElementById('bnmMapWorkspace')?.classList.remove('pick-mode-active');
        document.getElementById('btnPickMode')?.classList.remove('active');
        document.getElementById('assetLat').value = lat.toFixed(6);
        document.getElementById('assetLng').value = lng.toFixed(6);
        document.getElementById('addAssetModal')?.classList.remove('hidden');
        toast(`Koordinat diambil: ${lat.toFixed(5)}, ${lng.toFixed(5)}`);
        return;
      }

      if (state.drawMode === 'cable' || state.drawMode === 'area') {
        state.drawPoints.push([Number(lat.toFixed(6)), Number(lng.toFixed(6))]);
        updateTempDrawShape();
        return;
      }

      if (state.drawMode === 'measure') {
        state.measurePoints.push([lat, lng]);
        updateMeasureLine();
      }
    });

    state.map.on('dblclick', (e) => {
      if (state.drawMode === 'cable' && state.drawPoints.length >= 2) {
        L.DomEvent.stopPropagation(e);
        finishDrawCable();
      } else if (state.drawMode === 'area' && state.drawPoints.length >= 3) {
        L.DomEvent.stopPropagation(e);
        finishDrawArea();
      }
    });

    updateMarkerScaleByZoom();
  }

  function updateTempDrawShape() {
    if (state.tempDrawLine && state.map) state.map.removeLayer(state.tempDrawLine);
    if (!state.map || state.drawPoints.length === 0) return;
    state.tempDrawLine = state.drawMode === 'area'
      ? L.polygon(state.drawPoints, { color: '#7c3aed', weight: 2, dashArray: '5,5' }).addTo(state.map)
      : L.polyline(state.drawPoints, { color: '#2563eb', weight: 3, dashArray: '6,6' }).addTo(state.map);
  }

  function finishDrawCable() {
    const pts = [...state.drawPoints];
    const presetOdp = state.pendingDropcoreFromOdp;
    state.pendingDropcoreFromOdp = null;
    cancelDrawMode();
    if (pts.length < 2) return toast('Butuh minimal 2 titik untuk membuat jalur kabel.', 'error');

    document.getElementById('cableEditId').value = '';
    document.getElementById('cableForm')?.reset();
    if (presetOdp) {
      document.getElementById('cableName').value = `DC-${presetOdp.code}-${Date.now().toString().slice(-3)}`;
      document.getElementById('cableType').value = 'dropcore';
      document.getElementById('cableCores').value = 1;
      document.getElementById('cableColor').value = '#10b981';
    } else {
      document.getElementById('cableName').value = `KBL-${Date.now().toString().slice(-4)}`;
    }
    state.pendingCablePoints = pts;
    document.getElementById('cableModal')?.classList.remove('hidden');
  }

  function finishDrawArea() {
    const pts = [...state.drawPoints];
    cancelDrawMode();
    if (pts.length < 3) return toast('Butuh minimal 3 titik untuk polygon area.', 'error');
    const editingId = document.getElementById('areaEditId')?.value;
    if (editingId) {
      const area = state.data.areas.find((a) => String(a.id) === String(editingId));
      if (area) area.polygon = pts;
      scheduleSync();
      renderAll();
      toast(`Polygon wilayah ${area?.name || ''} diperbarui!`);
    } else {
      state.pendingAreaPolygon = pts;
      openAreaModal();
      toast('Polygon ditangkap! Isi nama wilayah lalu simpan.');
    }
  }

  function updateMeasureLine() {
    if (state.measureLine && state.map) state.map.removeLayer(state.measureLine);
    if (!state.map || state.measurePoints.length === 0) return;
    state.measureLine = L.polyline(state.measurePoints, { color: '#f59e0b', weight: 3, dashArray: '6,4' }).addTo(state.map);
    const totalM = calcPolylineMeters(state.measurePoints);
    toast(`Jarak ukur: ${totalM} meter (${state.measurePoints.length} titik). Klik Ukur lagi untuk reset.`);
  }

  function cancelDrawMode() {
    state.drawMode = null;
    state.drawPoints = [];
    state.measurePoints = [];
    if (state.tempDrawLine && state.map) { state.map.removeLayer(state.tempDrawLine); state.tempDrawLine = null; }
    if (state.measureLine && state.map) { state.map.removeLayer(state.measureLine); state.measureLine = null; }
    document.getElementById('bnmMapWorkspace')?.classList.remove('draw-cable-active', 'measure-active');
    document.getElementById('btnDrawCable')?.classList.remove('active');
    document.getElementById('btnDrawArea')?.classList.remove('active');
    document.getElementById('btnMeasure')?.classList.remove('active');
  }

  function renderMapMarkersOnly() {
    if (!state.map || !state.layers) return;
    Object.values(state.layers).forEach((lg) => lg.clearLayers());
    state.markerById.clear();

    // 1. Area Polygons
    if (state.layerPrefs.areaPolygons) {
      getAccessibleAreasList().forEach((area) => {
        if (!Array.isArray(area.polygon) || area.polygon.length < 3) return;
        const poly = L.polygon(area.polygon, {
          color: area.color || '#2563eb',
          weight: 2,
          fillOpacity: 0.08,
        });
        poly.bindTooltip(`Wilayah: ${esc(area.name)}`, { sticky: true });
        state.layers.areas.addLayer(poly);
      });
    }

    // 2. Fiber Cables
    getVisibleAssets(state.data.cables).forEach((cable) => {
      const cType = String(cable.type || 'distribution').toLowerCase();
      if (cType === 'backbone' && !state.layerPrefs.backbone) return;
      if (cType === 'distribution' && !state.layerPrefs.distribution) return;
      if (cType === 'dropcore' && !state.layerPrefs.dropcore) return;
      if (!Array.isArray(cable.points) || cable.points.length < 2) return;

      const defaultColor = cType === 'backbone' ? '#dc2626' : cType === 'dropcore' ? '#10b981' : '#2563eb';
      const line = L.polyline(cable.points, {
        color: cable.color || defaultColor,
        weight: cType === 'backbone' ? 4 : cType === 'dropcore' ? 2 : 3,
        dashArray: cType === 'dropcore' ? '4,4' : null,
      });
      line.on('click', () => openDetailPanel('cable', cable));
      line.bindTooltip(`${esc(cable.name)} (${esc(cType)} • ${cable.estLengthM || calcPolylineMeters(cable.points)}m)`);
      state.layers.cables.addLayer(line);
    });

    // 3. Point Assets (dengan viewport culling untuk customer > 80)
    const bounds = state.map.getBounds();
    const canDragAsset = (cat) => {
      if (cat === 'customer') return OMS.auth.hasPermission('maps.customer.edit');
      return OMS.auth.hasPermission('maps.odp_odc.edit');
    };

    ASSET_CATEGORIES.forEach((cat) => {
      const layerKey = cat === 'pole' ? 'poles' : `${cat}s`;
      if (!state.layerPrefs[cat]) return;
      let items = getVisibleAssets(state.data[CATEGORY_PLURAL[cat]]);

      if (cat === 'customer' && state.layerPrefs.offlineOnly) {
        items = items.filter((c) => /offline|los|down/i.test(String(c.status || 'Online')));
      }
      if (cat === 'customer' && items.length > 80 && bounds) {
        items = items.filter((c) => bounds.contains([Number(c.lat), Number(c.lng)]));
      }

      items.forEach((item) => {
        const lat = Number(item.lat);
        const lng = Number(item.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

        const draggable = canDragAsset(cat);
        const marker = L.marker([lat, lng], {
          icon: buildMarkerDivIcon(cat, item),
          draggable,
        });
        marker.on('click', () => openDetailPanel(cat, item));
        if (draggable) {
          marker.on('dragend', (ev) => {
            const oldLat = Number(item.lat);
            const oldLng = Number(item.lng);
            const pos = ev.target.getLatLng();
            item.lat = Number(pos.lat.toFixed(6));
            item.lng = Number(pos.lng.toFixed(6));
            syncLinkedCablesForAsset(item.code, item.lat, item.lng, oldLat, oldLng);
            scheduleSync();
            renderMapMarkersOnly();
            toast(`Posisi ${item.name} & kabel terhubung diperbarui.`);
          });
        }
        state.layers[layerKey].addLayer(marker);
        state.markerById.set(String(item.id), { marker, category: cat, item });
      });
    });
  }

  function renderAll() {
    recomputeOdpUsage();
    updateLayerCountsAndAreaDropdown();
    renderMapMarkersOnly();
    renderAssetTable();
    renderOltView();
    if (global.PopInventoryModule?.refresh && OMS.router.getCurrentView() === 'pop-inventory') {
      global.PopInventoryModule.refresh();
    }
  }

  function updateLayerCountsAndAreaDropdown() {
    const counts = {
      countPop: getVisibleAssets(state.data.pops).length,
      countOdc: getVisibleAssets(state.data.odcs).length,
      countOdp: getVisibleAssets(state.data.odps).length,
      countCustomer: getVisibleAssets(state.data.customers).length,
      countPole: getVisibleAssets(state.data.jointboxes).length,
    };
    Object.entries(counts).forEach(([id, v]) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(v);
    });

    const areas = getAccessibleAreasList();
    const areaListEl = document.getElementById('areaScopeList');
    const lblEl = document.getElementById('areaScopeLabel');
    if (lblEl) lblEl.textContent = state.selectedAreaFilter === 'ALL' ? 'Semua Wilayah' : state.selectedAreaFilter;

    if (areaListEl) {
      areaListEl.innerHTML =
        `<button type="button" class="btn btn-xs ${state.selectedAreaFilter === 'ALL' ? 'btn-primary' : 'btn-outline'} btn-block" style="margin-bottom:4px;" data-pick-area="ALL">Semua Wilayah</button>` +
        areas
          .map(
            (a) =>
              `<button type="button" class="btn btn-xs ${state.selectedAreaFilter === a.name ? 'btn-primary' : 'btn-outline'} btn-block" style="margin-bottom:4px;" data-pick-area="${esc(a.name)}">📍 ${esc(a.name)}</button>`
          )
          .join('');
      areaListEl.querySelectorAll('[data-pick-area]').forEach((b) => {
        b.addEventListener('click', () => {
          state.selectedAreaFilter = b.getAttribute('data-pick-area') || 'ALL';
          document.getElementById('areaScopeDropdown')?.classList.add('hidden');
          renderAll();
          fitBoundsToVisible();
        });
      });
    }

    const tableAreaSel = document.getElementById('assetTableAreaFilter');
    if (tableAreaSel) {
      const prev = tableAreaSel.value || 'ALL';
      tableAreaSel.innerHTML = '<option value="ALL">Semua Wilayah / Area</option>' +
        areas.map((a) => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
      tableAreaSel.value = prev;
    }
  }

  function fitBoundsToVisible() {
    if (!state.map) return;
    const coords = [];
    ASSET_CATEGORIES.forEach((cat) => {
      getVisibleAssets(state.data[CATEGORY_PLURAL[cat]]).forEach((x) => {
        if (Number.isFinite(Number(x.lat)) && Number.isFinite(Number(x.lng))) {
          coords.push([Number(x.lat), Number(x.lng)]);
        }
      });
    });
    if (coords.length > 0) {
      state.map.fitBounds(L.latLngBounds(coords), { padding: [40, 40], maxZoom: 16 });
    }
  }

  function focusOnAsset(lat, lng, title) {
    if (!state.map) return;
    state.map.setView([lat, lng], 18);
    if (state.searchBeacon) state.map.removeLayer(state.searchBeacon);
    state.searchBeacon = L.marker([lat, lng], {
      icon: L.divIcon({
        className: 'leaflet-div-icon',
        iconSize: [34, 34],
        iconAnchor: [17, 17],
        html: '<div class="gz-search-beacon"><div class="gz-search-beacon-ring"></div><span style="font-size:16px;">📍</span></div>',
      }),
    }).addTo(state.map);
    setTimeout(() => {
      if (state.searchBeacon && state.map) {
        state.map.removeLayer(state.searchBeacon);
        state.searchBeacon = null;
      }
    }, 6000);
    if (title) toast(`Fokus ke ${title}`);
  }

  // ==================== RIGHT DETAIL PANEL & ODP PORT MATRIX ====================
  function openDetailPanel(category, item) {
    state.selectedAssetId = item.id;
    const panel = document.getElementById('detailPanel');
    const title = document.getElementById('detailTitle');
    const body = document.getElementById('detailBody');
    if (!panel || !body) return;

    if (title) title.textContent = `${item.code || ''} — ${item.name || category}`;

    const isCable = category === 'cable';
    const canEdit = isCable
      ? OMS.auth.hasAnyPermission(['maps.dropcore.edit', 'maps.backbone.edit'])
      : category === 'customer'
      ? OMS.auth.hasPermission('maps.customer.edit')
      : OMS.auth.hasPermission('maps.odp_odc.edit');
    const canDel = OMS.auth.hasPermission('maps.delete');

    let extraHtml = '';
    if (category === 'odp') {
      const cap = parseInt(item.capacity || 8, 10);
      const custs = state.data.customers.filter((c) => String(c.odpCode || '').toUpperCase() === String(item.code || '').toUpperCase());
      const slots = [];
      for (let i = 1; i <= cap; i++) {
        const occ = custs.find((c) => String(c.odpPort || '').toLowerCase().includes(`port ${i}`));
        slots.push(
          occ
            ? `<div style="display:flex; justify-content:space-between; padding:4px 6px; background:#eff6ff; border-radius:6px; font-size:0.76rem; margin-bottom:4px;"><span>Port ${i}: <strong>${esc(occ.name)}</strong></span><span class="badge ${/offline/i.test(occ.status) ? 'badge-out' : 'badge-in'}">${esc(occ.status || 'Online')}</span></div>`
            : `<div style="display:flex; justify-content:space-between; align-items:center; padding:4px 6px; background:#ecfdf5; border-radius:6px; font-size:0.76rem; margin-bottom:4px;"><span>Port ${i}: Kosong</span>${OMS.auth.hasPermission('maps.customer.edit') ? `<button type="button" class="btn btn-xs btn-primary" onclick="BNMModule.openAddCustomerFromOdp('${esc(item.id)}', 'Port ${i}')">+ Pasang</button>` : ''}</div>`
        );
      }
      extraHtml = `<div style="margin-top:10px;"><strong>Port ODP (${custs.length}/${cap}):</strong><div style="margin-top:6px;">${slots.join('')}</div></div>`;
    } else if (category === 'pop') {
      const devs = global.PopInventoryModule ? global.PopInventoryModule.getDevicesForPop(item.id) : [];
      extraHtml = `
        <div style="margin-top:10px; padding:8px; background:#f8fafc; border-radius:8px;">
          <strong>Perangkat di POP ini: ${devs.length}</strong>
          <div style="margin-top:6px;" class="btn-group">
            <button type="button" class="btn btn-xs btn-secondary" onclick="OMS.router.navigate('pop-inventory')">Kelola Perangkat POP</button>
          </div>
        </div>`;
    } else if (category === 'customer') {
      extraHtml = `
        <div style="margin-top:8px; font-size:0.82rem; background:#f8fafc; padding:8px; border-radius:8px;">
          <div><strong>ODP Induk:</strong> ${esc(item.odpCode || '-')} (${esc(item.odpPort || '-')})</div>
          <div><strong>OLT / PON:</strong> ${esc(item.oltCode || '-')} • ${esc(item.ponPort || '-')}</div>
          <div><strong>MAC/SN:</strong> <code>${esc(item.onuMac || '-')}</code></div>
          <div><strong>Redaman RX:</strong> <strong>${item.rxPowerDbm ?? '-'} dBm</strong></div>
        </div>`;
    }

    const gmapsUrl = !isCable && item.lat && item.lng ? `https://www.google.com/maps?q=${item.lat},${item.lng}` : '';

    body.innerHTML = `
      <div style="font-size:0.84rem; line-height:1.5;">
        <div><span class="badge badge-info">${esc(category.toUpperCase())}</span> <span class="badge">${esc(item.area || '-')}</span></div>
        ${!isCable ? `<div style="margin-top:6px;"><strong>Koordinat:</strong> <code>${item.lat}, ${item.lng}</code></div>` : `<div><strong>Panjang:</strong> ${item.estLengthM || 0} m (${item.coreCount || 12} Core)</div>`}
        ${item.address ? `<div><strong>Alamat:</strong> ${esc(item.address)}</div>` : ''}
        ${item.notes ? `<div><strong>Catatan:</strong> ${esc(item.notes)}</div>` : ''}
        ${extraHtml}
        <div class="btn-group" style="margin-top:12px;">
          ${gmapsUrl ? `<a href="${gmapsUrl}" target="_blank" class="btn btn-xs btn-outline">🌐 Google Maps</a>` : ''}
          ${canEdit && !isCable ? `<button type="button" class="btn btn-xs btn-primary" onclick="BNMModule.openEditAsset('${esc(category)}', '${esc(item.id)}')">✏️ Edit</button>` : ''}
          ${canDel ? `<button type="button" class="btn btn-xs btn-danger" onclick="BNMModule.deleteAsset('${esc(category)}', '${esc(item.id)}')">🗑️ Hapus</button>` : ''}
        </div>
      </div>
    `;

    panel.classList.remove('hidden');
  }

  // ==================== ASSET TABLE VIEW ====================
  function renderAssetTable() {
    const head = document.getElementById('assetTableHead');
    const tbody = document.getElementById('assetTableBody');
    if (!head || !tbody) return;

    const counts = {
      tabCountPop: getVisibleAssets(state.data.pops).length,
      tabCountOdc: getVisibleAssets(state.data.odcs).length,
      tabCountOdp: getVisibleAssets(state.data.odps).length,
      tabCountCustomer: getVisibleAssets(state.data.customers).length,
      tabCountPole: getVisibleAssets(state.data.jointboxes).length,
      tabCountCable: getVisibleAssets(state.data.cables).length,
    };
    Object.entries(counts).forEach(([id, v]) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(v);
    });

    const tab = state.activeAssetTab;
    document.getElementById('cableSubtypeFilter')?.classList.toggle('hidden', tab !== 'cable');

    const kw = (document.getElementById('assetTableSearch')?.value || '').trim().toLowerCase();
    const areaF = document.getElementById('assetTableAreaFilter')?.value || 'ALL';
    const cableSub = document.getElementById('cableSubtypeFilter')?.value || 'ALL';

    let rows = getVisibleAssets(state.data[CATEGORY_PLURAL[tab]] || []);
    if (areaF !== 'ALL') rows = rows.filter((r) => getItemAreaName(r) === areaF);
    if (tab === 'cable' && cableSub !== 'ALL') rows = rows.filter((r) => String(r.type || '').toLowerCase() === cableSub);
    if (kw) {
      rows = rows.filter((r) =>
        [r.code, r.name, r.area, r.odpCode, r.oltCode, r.onuMac, r.address, r.notes].join(' ').toLowerCase().includes(kw)
      );
    }

    const canDel = OMS.auth.hasPermission('maps.delete');
    const bulkBtn = document.getElementById('btnBulkDeleteAssets');
    if (bulkBtn) bulkBtn.classList.toggle('hidden', !canDel);

    head.innerHTML = tab === 'cable'
      ? `<tr><th><input type="checkbox" id="selectAllAssetsCb" /></th><th>Kode/Nama</th><th>Tipe</th><th>Core</th><th>Panjang</th><th>Area</th><th>Aksi</th></tr>`
      : `<tr><th><input type="checkbox" id="selectAllAssetsCb" /></th><th>Kode</th><th>Nama</th><th>Wilayah</th><th>Koordinat</th><th>Info/Status</th><th>Aksi</th></tr>`;

    tbody.innerHTML = rows.length === 0
      ? '<tr><td colspan="7" class="text-center text-muted">Tidak ada data aset pada filter ini.</td></tr>'
      : rows.map((r) => {
          if (tab === 'cable') {
            return `<tr>
              <td><input type="checkbox" class="asset-bulk-cb" value="${esc(r.id)}" /></td>
              <td><strong>${esc(r.name)}</strong></td>
              <td><span class="badge badge-info">${esc(r.type)}</span></td>
              <td>${r.coreCount || 12} Core</td>
              <td>${r.estLengthM || 0} m</td>
              <td>${esc(r.area || '-')}</td>
              <td>${canDel ? `<button type="button" class="btn-icon-danger" onclick="BNMModule.deleteAsset('cable', '${esc(r.id)}')">Hapus</button>` : '-'}</td>
            </tr>`;
          }
          const extraInfo = tab === 'odp'
            ? `${r.usedPorts || 0}/${r.capacity || 8} port`
            : tab === 'customer'
            ? `${esc(r.odpCode || '-')} • ${r.rxPowerDbm ?? '-'} dBm`
            : esc(r.status || 'Active');
          return `<tr>
            <td><input type="checkbox" class="asset-bulk-cb" value="${esc(r.id)}" /></td>
            <td><code>${esc(r.code)}</code></td>
            <td><strong>${esc(r.name)}</strong></td>
            <td>${esc(r.area || '-')}</td>
            <td class="text-sm"><code>${Number(r.lat).toFixed(5)}, ${Number(r.lng).toFixed(5)}</code></td>
            <td class="text-sm">${extraInfo}</td>
            <td>
              <div class="btn-group">
                <button type="button" class="btn btn-xs btn-outline" onclick="BNMModule.flyTo('${esc(tab)}', '${esc(r.id)}')">📍 Peta</button>
                <button type="button" class="btn-icon-edit" onclick="BNMModule.openEditAsset('${esc(tab)}', '${esc(r.id)}')">Edit</button>
                ${canDel ? `<button type="button" class="btn-icon-danger" onclick="BNMModule.deleteAsset('${esc(tab)}', '${esc(r.id)}')">Hapus</button>` : ''}
              </div>
            </td>
          </tr>`;
        }).join('');

    document.getElementById('selectAllAssetsCb')?.addEventListener('change', (e) => {
      document.querySelectorAll('.asset-bulk-cb').forEach((cb) => { cb.checked = e.target.checked; });
    });
  }

  // ==================== OLT & ONU MONITOR + COPY PNG + RENAME ====================
  function renderOltView() {
    const allowed = OMS.auth.getAllowedAreas();
    const visibleOlts = allowed
      ? state.data.olts.filter((o) => !o.area || allowed.some((a) => a.toLowerCase() === String(o.area).toLowerCase()))
      : state.data.olts;

    const sumEl = document.getElementById('oltSummaryCards');
    const listEl = document.getElementById('oltListGrid');
    const oltSel = document.getElementById('oltSelect');

    let totalOnus = 0, onlineOnus = 0, offlineOnus = 0;
    visibleOlts.forEach((o) => {
      (o.onus || []).forEach((u) => {
        totalOnus++;
        if (/offline|los|down/i.test(String(u.status || ''))) offlineOnus++;
        else onlineOnus++;
      });
    });

    if (sumEl) {
      sumEl.innerHTML = `
        <div class="stat-card"><div class="stat-label">Total OLT</div><div class="stat-value">${visibleOlts.length}</div><div class="stat-meta">Perangkat OLT terdaftar</div></div>
        <div class="stat-card stat-dismantle"><div class="stat-label">Total ONU</div><div class="stat-value text-dismantle">${totalOnus}</div><div class="stat-meta">Terbaca dari OLT</div></div>
        <div class="stat-card stat-in"><div class="stat-label">ONU Online</div><div class="stat-value text-success">${onlineOnus}</div><div class="stat-meta">Status terhubung normal</div></div>
        <div class="stat-card stat-out"><div class="stat-label">ONU Offline / LOS</div><div class="stat-value text-danger">${offlineOnus}</div><div class="stat-meta">Perlu pemeriksaan redaman/jalur</div></div>
      `;
    }

    const canManageOlt = OMS.auth.hasPermission('olt.manage');
    const canSyncOlt = OMS.auth.hasPermission('olt.sync');
    if (listEl) {
      listEl.innerHTML = visibleOlts.length === 0
        ? '<div class="card"><div class="card-body text-muted">Belum ada perangkat OLT terdaftar.</div></div>'
        : visibleOlts.map((o) => `
          <div class="card">
            <div class="card-header card-header-flex">
              <strong>${esc(o.name)}</strong>
              <span class="badge ${o.status === 'active' ? 'badge-in' : 'badge-out'}">${esc(o.status || 'Unknown')}</span>
            </div>
            <div class="card-body">
              <div class="text-sm text-muted" style="margin-bottom:6px;">${esc(o.brand)} &bull; ${esc(o.protocol)} &bull; ${(o.onus || []).length} ONU</div>
              <div class="text-sm"><code>${esc(o.ip)}:${o.port || 80}</code> (${o.latencyMs || '-'}ms)</div>
              <div class="filter-bar" style="margin-top:10px;">
                ${canSyncOlt ? `<button type="button" class="btn btn-sm btn-primary" onclick="BNMModule.syncOlt('${esc(o.id)}')">&#128260; Sync</button>` : ''}
                ${canManageOlt ? `<button type="button" class="btn btn-sm btn-outline" onclick="BNMModule.editOlt('${esc(o.id)}')">Edit</button>` : ''}
                ${canManageOlt ? `<button type="button" class="btn btn-sm btn-danger-outline" onclick="BNMModule.deleteOlt('${esc(o.id)}')">Hapus</button>` : ''}
              </div>
            </div>
          </div>`).join('');
    }

    if (oltSel) {
      const prev = oltSel.value || 'ALL';
      oltSel.innerHTML = '<option value="ALL">Semua OLT</option>' +
        visibleOlts.map((o) => `<option value="${esc(o.id)}">${esc(o.name)} (${(o.onus || []).length} ONU)</option>`).join('');
      if (prev === 'ALL' || visibleOlts.some((o) => o.id === prev)) oltSel.value = prev;
    }

    renderOltOnuTable(visibleOlts);
  }

  function renderOltOnuTable(visibleOlts) {
    const tbody = document.getElementById('oltOnuTableBody');
    const ponSel = document.getElementById('oltFilterPon');
    if (!tbody) return;

    const selOltId = document.getElementById('oltSelect')?.value || 'ALL';
    const selPon = ponSel?.value || 'ALL';
    const selStatus = document.getElementById('oltFilterStatus')?.value || 'ALL';
    const selRed = document.getElementById('oltFilterRedaman')?.value || 'ALL';
    const kw = (document.getElementById('oltOnuSearch')?.value || '').trim().toLowerCase();

    const ponSet = new Set();
    let rows = [];
    visibleOlts.forEach((olt) => {
      if (selOltId !== 'ALL' && olt.id !== selOltId) return;
      (olt.onus || []).forEach((onu) => {
        if (onu.ponPort) ponSet.add(onu.ponPort);
        rows.push({ olt, onu });
      });
    });

    if (ponSel) {
      const sortedPons = Array.from(ponSet).sort();
      ponSel.innerHTML = '<option value="ALL">Semua Port PON</option>' +
        sortedPons.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
      if (selPon === 'ALL' || ponSet.has(selPon)) ponSel.value = selPon;
    }

    rows = rows.filter(({ olt, onu }) => {
      if (selPon !== 'ALL' && onu.ponPort !== selPon) return false;
      const isOff = /offline|los|down/i.test(String(onu.status || ''));
      if (selStatus === 'Online' && isOff) return false;
      if (selStatus === 'Offline' && !isOff) return false;
      const rx = parseFloat(onu.rxPowerDbm);
      if (selRed === 'GOOD' && !(rx >= -24)) return false;
      if (selRed === 'WARN' && !(rx < -24 && rx >= -27)) return false;
      if (selRed === 'BAD' && !(rx < -27)) return false;
      if (kw) {
        const h = [olt.name, onu.onuId, onu.name, onu.mac, onu.ponPort].join(' ').toLowerCase();
        if (!h.includes(kw)) return false;
      }
      return true;
    });

    state.lastFilteredOnus = rows;
    const canManageOlt = OMS.auth.hasPermission('olt.manage');

    tbody.innerHTML = rows.length === 0
      ? '<tr><td colspan="8" class="text-center text-muted">Belum ada data ONU sesuai filter.</td></tr>'
      : rows.slice(0, 300).map(({ olt, onu }) => {
          const isOff = /offline|los|down/i.test(String(onu.status || ''));
          const rx = parseFloat(onu.rxPowerDbm);
          const rxCls = isOff ? 'text-muted' : rx >= -24 ? 'text-success' : rx >= -27 ? 'text-dismantle' : 'text-danger';
          return `<tr>
            <td><strong>${esc(olt.name)}</strong></td>
            <td>${esc(onu.ponPort || '-')}</td>
            <td><code>${esc(onu.onuId)}</code></td>
            <td><strong>${esc(onu.name)}</strong></td>
            <td><code>${esc(onu.mac)}</code></td>
            <td class="${rxCls}"><strong>${isOff ? 'LOS' : `${Number.isFinite(rx) ? rx.toFixed(2) : '-'} dBm`}</strong></td>
            <td><span class="badge ${isOff ? 'badge-out' : 'badge-in'}">${isOff ? 'Offline' : 'Online'}</span></td>
            <td>${canManageOlt ? `<button type="button" class="btn-icon-edit" onclick="BNMModule.openRenameOnu('${esc(olt.id)}', '${esc(onu.onuId)}', '${esc(onu.mac)}', '${esc(onu.name)}')">Rename</button>` : '-'}</td>
          </tr>`;
        }).join('');
  }

  function copyAllPonRedamanImage() {
    if (!state.lastFilteredOnus.length) return toast('Tidak ada baris ONU untuk disalin.', 'error');
    const rows = state.lastFilteredOnus.slice(0, 60);
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 90 + rows.length * 28;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvas.width, 54);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 16px Inter, sans-serif';
    ctx.fillText(`Laporan Redaman OLT (${rows.length} ONU) — Office Management System`, 20, 33);

    rows.forEach(({ olt, onu }, idx) => {
      const y = 80 + idx * 28;
      ctx.fillStyle = idx % 2 === 0 ? '#f8fafc' : '#ffffff';
      ctx.fillRect(10, y - 18, 880, 26);
      ctx.fillStyle = '#0f172a';
      ctx.font = '12px Inter, sans-serif';
      ctx.fillText(`${olt.name} | ${onu.ponPort} | ${onu.name} | ${onu.mac} | ${onu.rxPowerDbm} dBm (${onu.status})`, 20, y);
    });

    canvas.toBlob(async (blob) => {
      if (!blob) return;
      if (navigator.clipboard && global.ClipboardItem) {
        try {
          await navigator.clipboard.write([new global.ClipboardItem({ 'image/png': blob })]);
          toast('Gambar redaman PON disalin ke clipboard!');
          return;
        } catch { /* fallback download */ }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `Redaman_PON_${new Date().toISOString().slice(0, 10)}.png`;
      a.click();
    });
  }

  // ==================== EXCEL & KMZ EXPORT / IMPORT ====================
  function exportAssetsToExcel() {
    if (typeof XLSX === 'undefined') return toast('Library SheetJS (XLSX) belum dimuat.', 'error');
    const wb = XLSX.utils.book_new();
    ['pop', 'odc', 'odp', 'customer', 'pole'].forEach((cat) => {
      const items = getVisibleAssets(state.data[CATEGORY_PLURAL[cat]]).map((x) => ({
        Kode: x.code,
        Nama: x.name,
        Wilayah: x.area || '',
        Latitude: x.lat,
        Longitude: x.lng,
        GoogleMaps: `https://www.google.com/maps?q=${x.lat},${x.lng}`,
        Status: x.status || '',
        Induk: x.odpCode || x.odcCode || x.popCode || '',
        Redaman: x.rxPowerDbm ?? '',
        Catatan: x.notes || '',
      }));
      const ws = XLSX.utils.json_to_sheet(items);
      XLSX.utils.book_append_sheet(wb, ws, cat.toUpperCase());
    });
    XLSX.writeFile(wb, `ISP_Maps_Export_${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast('File Excel ISP Maps berhasil diunduh!');
  }

  async function exportAssetsToKmz() {
    if (typeof JSZip === 'undefined') return toast('Library JSZip belum dimuat.', 'error');
    const placemarks = [];
    ASSET_CATEGORIES.forEach((cat) => {
      getVisibleAssets(state.data[CATEGORY_PLURAL[cat]]).forEach((x) => {
        if (!x.lat || !x.lng) return;
        placemarks.push(`<Placemark><name>${esc(x.name || x.code)}</name><description>${esc(`${cat.toUpperCase()} | ${x.code} | ${x.area || ''}`)}</description><Point><coordinates>${x.lng},${x.lat},0</coordinates></Point></Placemark>`);
      });
    });
    getVisibleAssets(state.data.cables).forEach((c) => {
      if (!Array.isArray(c.points) || c.points.length < 2) return;
      const coordsStr = c.points.map((p) => `${p[1]},${p[0]},0`).join(' ');
      placemarks.push(`<Placemark><name>${esc(c.name)}</name><LineString><coordinates>${coordsStr}</coordinates></LineString></Placemark>`);
    });
    const kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>ISP Maps Export</name>${placemarks.join('')}</Document></kml>`;
    const zip = new JSZip();
    zip.file('doc.kml', kml);
    const blob = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ISP_Maps_${new Date().toISOString().slice(0, 10)}.kmz`;
    a.click();
    toast('File KMZ Google Earth berhasil diunduh!');
  }

  async function runExcelImport() {
    const file = document.getElementById('importExcelFile')?.files?.[0];
    if (!file || typeof XLSX === 'undefined') return toast('Pilih file Excel/CSV terlebih dahulu.', 'error');
    const targetType = document.getElementById('importTargetType')?.value || 'customer';
    const defArea = document.getElementById('importAreaId')?.value || '';
    const statusEl = document.getElementById('importExcelStatus');

    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet);
    let added = 0;
    const invalid = [];

    for (const r of rows) {
      let lat = parseFloat(r.Latitude ?? r.lat ?? r.Lat);
      let lng = parseFloat(r.Longitude ?? r.lng ?? r.Lng ?? r.Lon);
      const link = r.GoogleMaps || r.Link || r.URL || r.Koordinat || '';
      if ((!Number.isFinite(lat) || !Number.isFinite(lng)) && link) {
        const m = String(link).match(/(-?\d{1,2}\.\d{3,})[,\s]+(-?\d{1,3}\.\d{3,})/);
        if (m) {
          lat = parseFloat(m[1]);
          lng = parseFloat(m[2]);
        } else if (/http/i.test(link)) {
          try {
            const res = await api(`/api/resolve-gmaps?url=${encodeURIComponent(link)}`);
            if (res?.coords) { lat = res.coords.lat; lng = res.coords.lng; }
          } catch { /* ignore */ }
        }
      }
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        invalid.push(r);
        continue;
      }
      const key = CATEGORY_PLURAL[targetType];
      state.data[key].push({
        id: genId(targetType),
        code: String(r.Kode || r.Code || `${targetType.toUpperCase()}-${Date.now().toString().slice(-4)}`),
        name: String(r.Nama || r.Name || 'Aset Import'),
        area: String(r.Wilayah || r.Area || defArea),
        lat,
        lng,
        status: String(r.Status || 'Online'),
        odpCode: String(r.ODP || r.Induk || ''),
        notes: String(r.Catatan || r.Notes || ''),
      });
      added++;
    }

    state.lastImportInvalidRows = invalid;
    document.getElementById('btnDownloadInvalidRows')?.classList.toggle('hidden', invalid.length === 0);
    if (statusEl) statusEl.textContent = `Selesai: ${added} berhasil diimport, ${invalid.length} gagal koordinat.`;
    scheduleSync(true);
    renderAll();
  }

  async function runKmzImport() {
    const file = document.getElementById('importKmzFile')?.files?.[0];
    if (!file) return toast('Pilih file KMZ/KML terlebih dahulu.', 'error');
    const statusEl = document.getElementById('importKmzStatus');

    let kmlText = '';
    if (file.name.toLowerCase().endsWith('.kmz') && typeof JSZip !== 'undefined') {
      const zip = await JSZip.loadAsync(file);
      const kmlName = Object.keys(zip.files).find((n) => n.toLowerCase().endsWith('.kml'));
      if (kmlName) kmlText = await zip.files[kmlName].async('text');
    } else {
      kmlText = await file.text();
    }
    if (!kmlText) return toast('File KML di dalam arsip tidak ditemukan.', 'error');

    const doc = new DOMParser().parseFromString(kmlText, 'text/xml');
    if (doc.querySelector('NetworkLink') && doc.querySelectorAll('Placemark').length === 0) {
      if (statusEl) statusEl.textContent = 'File KML berupa NetworkLink (tautan online). Export ulang KML penuh (bukan NetworkLink) dari Google My Maps.';
      return;
    }

    let pts = 0, lines = 0;
    doc.querySelectorAll('Placemark').forEach((pm) => {
      const name = pm.querySelector('name')?.textContent?.trim() || 'Placemark';
      const pointCoords = pm.querySelector('Point > coordinates')?.textContent?.trim();
      const lineCoords = pm.querySelector('LineString > coordinates')?.textContent?.trim();
      if (pointCoords) {
        const [lng, lat] = pointCoords.split(',').map(Number);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          const isOdp = /odp/i.test(name);
          const isPop = /pop/i.test(name);
          const isOdc = /odc/i.test(name);
          const key = isPop ? 'pops' : isOdc ? 'odcs' : isOdp ? 'odps' : 'customers';
          state.data[key].push({ id: genId('kml'), code: name.slice(0, 18), name, lat, lng, status: 'Online' });
          pts++;
        }
      } else if (lineCoords) {
        const coords = lineCoords.split(/\s+/).map((p) => p.split(',').map(Number)).filter((arr) => Number.isFinite(arr[1]) && Number.isFinite(arr[0])).map(([lng, lat]) => [lat, lng]);
        if (coords.length >= 2) {
          state.data.cables.push({ id: genId('kbl'), name, type: 'distribution', points: coords, estLengthM: calcPolylineMeters(coords), coreCount: 12 });
          lines++;
        }
      }
    });

    if (statusEl) statusEl.textContent = `Berhasil import ${pts} titik aset dan ${lines} jalur kabel.`;
    scheduleSync(true);
    renderAll();
  }

  // ==================== ASSET & OLT & AREA & CUSTOM ICON MODALS ====================
  function populateAssetModalDropdowns(cat, selectedArea, selectedOdp) {
    const areaSel = document.getElementById('assetArea');
    if (areaSel) {
      areaSel.innerHTML = '<option value="">- Pilih Area -</option>' +
        getAccessibleAreasList().map((a) => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
      if (selectedArea) areaSel.value = selectedArea;
    }
    const parentSel = document.getElementById('assetParentId');
    if (parentSel) {
      const parents = cat === 'customer' ? state.data.odps : cat === 'odp' ? state.data.odcs : state.data.pops;
      parentSel.innerHTML = '<option value="">- Tidak ada -</option>' +
        parents.map((p) => `<option value="${esc(p.code)}">${esc(p.code)} — ${esc(p.name)}</option>`).join('');
      if (selectedOdp) parentSel.value = selectedOdp;
    }
    const oltSel = document.getElementById('assetOltId');
    if (oltSel) {
      oltSel.innerHTML = '<option value="">- Opsional -</option>' +
        state.data.olts.map((o) => `<option value="${esc(o.name)}">${esc(o.name)} (${esc(o.brand)})</option>`).join('');
    }
  }

  function openAddAssetModal(cat = 'customer') {
    document.getElementById('assetEditId').value = '';
    document.getElementById('assetEditCategory').value = '';
    document.getElementById('addAssetForm')?.reset();
    document.getElementById('assetCategory').value = cat;
    document.getElementById('addAssetModalTitle').textContent = 'Tambah Aset Jaringan Baru';
    populateAssetModalDropdowns(cat);
    document.getElementById('addAssetModal')?.classList.remove('hidden');
  }

  function openAreaModal() {
    const list = document.getElementById('areaListContainer');
    if (list) {
      list.innerHTML = state.data.areas.length === 0
        ? '<p class="text-muted text-sm">Belum ada wilayah dibuat.</p>'
        : state.data.areas.map((a) => `
          <div class="flex-between" style="padding:6px 0; border-bottom:1px solid #f1f5f9;">
            <span><span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${esc(a.color)};"></span> <strong>${esc(a.name)}</strong></span>
            <button type="button" class="btn-icon-danger" onclick="BNMModule.deleteArea('${esc(a.id)}')">Hapus</button>
          </div>`).join('');
    }
    document.getElementById('areaModal')?.classList.remove('hidden');
  }

  function openCustomIconsModal() {
    const body = document.getElementById('markerIconsBody');
    if (!body) return;
    body.innerHTML = ASSET_CATEGORIES.map((cat) => {
      const cfg = getMarkerIconCfg(cat);
      return `<div class="form-grid-3" style="align-items:end; margin-bottom:10px; padding-bottom:8px; border-bottom:1px solid #e2e8f0;">
        <div class="form-group"><label>${cat.toUpperCase()} Emoji</label><input type="text" id="ico-emoji-${cat}" value="${esc(cfg.emoji)}" /></div>
        <div class="form-group"><label>Warna Marker</label><input type="color" id="ico-color-${cat}" value="${esc(cfg.color)}" /></div>
        <div class="form-group"><label>Upload Gambar Kustom (Opsional)</label><input type="file" accept="image/*" id="ico-file-${cat}" class="form-control-sm" /></div>
      </div>`;
    }).join('') + '<button type="button" id="btnSaveCustomIcons" class="btn btn-primary btn-sm">Simpan Ikon Marker</button>';

    document.getElementById('btnSaveCustomIcons')?.addEventListener('click', async () => {
      for (const cat of ASSET_CATEGORIES) {
        const prev = getMarkerIconCfg(cat);
        let imgUrl = prev.imageDataUrl || '';
        const f = document.getElementById(`ico-file-${cat}`)?.files?.[0];
        if (f) {
          imgUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
        }
        state.data.customMarkerIcons[cat] = {
          emoji: document.getElementById(`ico-emoji-${cat}`)?.value || prev.emoji,
          color: document.getElementById(`ico-color-${cat}`)?.value || prev.color,
          imageDataUrl: imgUrl,
        };
      }
      scheduleSync(true);
      renderMapMarkersOnly();
      document.getElementById('markerIconsModal')?.classList.add('hidden');
      toast('Ikon marker kustom disimpan!');
    });

    document.getElementById('markerIconsModal')?.classList.remove('hidden');
  }

  // ==================== GLOBAL SEARCH & LAYER MODAL ====================
  function bindGlobalSearch() {
    const inp = document.getElementById('globalSearchInput');
    const sug = document.getElementById('globalSearchSuggestions');
    const clr = document.getElementById('searchClearBtn');
    if (!inp || !sug) return;

    inp.addEventListener('input', () => {
      const q = inp.value.trim();
      clr?.classList.toggle('hidden', !q);
      if (!q) { sug.classList.add('hidden'); return; }

      const lower = q.toLowerCase();
      const hits = [];
      ASSET_CATEGORIES.forEach((cat) => {
        getVisibleAssets(state.data[CATEGORY_PLURAL[cat]]).forEach((x) => {
          if ([x.code, x.name, x.address, x.odpCode, x.onuMac].join(' ').toLowerCase().includes(lower)) {
            hits.push({ cat, item: x });
          }
        });
      });

      const coordMatch = q.match(/(-?\d{1,2}\.\d{3,})[,\s]+(-?\d{1,3}\.\d{3,})/);
      let html = hits.slice(0, 10).map(({ cat, item }) =>
        `<div style="padding:8px 12px; border-bottom:1px solid #f1f5f9; cursor:pointer;" data-hit-cat="${esc(cat)}" data-hit-id="${esc(item.id)}">
          <strong>${esc(item.name)}</strong> <span class="badge badge-info">${cat.toUpperCase()}</span>
          <div class="text-sm text-muted">${esc(item.code)} • ${esc(item.area || '')}</div>
        </div>`
      ).join('');

      if (coordMatch) {
        html = `<div style="padding:8px 12px; background:#eff6ff; cursor:pointer;" data-hit-coord="${coordMatch[1]},${coordMatch[2]}">📍 Loncat ke koordinat <strong>${coordMatch[1]}, ${coordMatch[2]}</strong></div>` + html;
      }
      html += `<div style="padding:8px 12px; cursor:pointer; color:#2563eb;" data-hit-nom="${esc(q)}">🌍 Cari alamat "${esc(q)}" via OpenStreetMap</div>`;

      sug.innerHTML = html;
      sug.classList.remove('hidden');

      sug.querySelectorAll('[data-hit-id]').forEach((el) => {
        el.addEventListener('click', () => {
          const res = findAssetById(el.getAttribute('data-hit-id'));
          sug.classList.add('hidden');
          if (res) {
            focusOnAsset(Number(res.item.lat), Number(res.item.lng), res.item.name);
            openDetailPanel(res.category, res.item);
          }
        });
      });
      sug.querySelector('[data-hit-coord]')?.addEventListener('click', (e) => {
        const [lat, lng] = e.currentTarget.getAttribute('data-hit-coord').split(',').map(Number);
        sug.classList.add('hidden');
        focusOnAsset(lat, lng, `${lat}, ${lng}`);
      });
      sug.querySelector('[data-hit-nom]')?.addEventListener('click', async () => {
        sug.classList.add('hidden');
        const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`).then((x) => x.json()).catch(() => []);
        if (r && r[0]) focusOnAsset(parseFloat(r[0].lat), parseFloat(r[0].lon), r[0].display_name);
        else toast('Alamat tidak ditemukan di peta.', 'error');
      });
    });

    clr?.addEventListener('click', () => {
      inp.value = '';
      clr.classList.add('hidden');
      sug.classList.add('hidden');
    });

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (OMS.router.getCurrentView() === 'maps-network') {
          e.preventDefault();
          inp.focus();
        }
      }
    });
  }

  function openLayerAssetListModal(cat) {
    const items = getVisibleAssets(state.data[CATEGORY_PLURAL[cat]] || []);
    document.getElementById('layerAssetModalTitle').textContent = `Daftar ${cat.toUpperCase()} Terfilter (${items.length})`;
    document.getElementById('layerAssetModalBody').innerHTML = `
      <table class="table">
        <thead><tr><th>Kode</th><th>Nama</th><th>Wilayah</th><th>Aksi</th></tr></thead>
        <tbody>${items.slice(0, 200).map((x) => `<tr>
          <td><code>${esc(x.code)}</code></td><td><strong>${esc(x.name)}</strong></td><td>${esc(x.area || '-')}</td>
          <td><button type="button" class="btn btn-xs btn-primary" onclick="document.getElementById('layerAssetModal').classList.add('hidden'); BNMModule.flyTo('${esc(cat)}', '${esc(x.id)}');">Lokasi 📍</button></td>
        </tr>`).join('')}</tbody>
      </table>`;
    document.getElementById('layerAssetModal')?.classList.remove('hidden');
  }

  // ==================== BIND EVENTS ONCE ====================
  function bindEvents() {
    if (state.eventsBound) return;
    state.eventsBound = true;
    bindGlobalSearch();

    // Dropdowns toggle
    document.getElementById('areaScopeBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('areaScopeDropdown')?.classList.toggle('hidden');
      document.getElementById('layerFilterDropdown')?.classList.add('hidden');
    });
    document.getElementById('layerFilterBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('layerFilterDropdown')?.classList.toggle('hidden');
      document.getElementById('areaScopeDropdown')?.classList.add('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!document.getElementById('areaScopeDropdown')?.contains(e.target)) document.getElementById('areaScopeDropdown')?.classList.add('hidden');
      if (!document.getElementById('layerFilterDropdown')?.contains(e.target)) document.getElementById('layerFilterDropdown')?.classList.add('hidden');
    });

    // All layer checkboxes (preserving exact filter logic + persistence)
    const layerMap = {
      layerPop: 'pop', layerOdc: 'odc', layerOdp: 'odp', layerCustomer: 'customer', layerPole: 'pole',
      layerBackbone: 'backbone', layerDistribution: 'distribution', layerDropcore: 'dropcore',
      layerOfflineOnly: 'offlineOnly', layerAreaPolygons: 'areaPolygons', layerLabels: 'labels',
    };
    Object.entries(layerMap).forEach(([elId, key]) => {
      document.getElementById(elId)?.addEventListener('change', (e) => {
        state.layerPrefs[key] = e.target.checked;
        saveLayerPrefs();
        syncBottomHudPills();
        renderMapMarkersOnly();
      });
    });

    // Bottom HUD quick toggles synced two-way with Layer checkboxes
    const bindHud = (btnId, chkId, key) => {
      document.getElementById(btnId)?.addEventListener('click', () => {
        state.layerPrefs[key] = !state.layerPrefs[key];
        const cb = document.getElementById(chkId);
        if (cb) cb.checked = state.layerPrefs[key];
        saveLayerPrefs();
        syncBottomHudPills();
        renderMapMarkersOnly();
      });
    };
    bindHud('hudBackbone', 'layerBackbone', 'backbone');
    bindHud('hudDistribution', 'layerDistribution', 'distribution');
    bindHud('hudDropcore', 'layerDropcore', 'dropcore');

    // Clickable layer counters -> modal list
    [['countPop', 'pop'], ['countOdc', 'odc'], ['countOdp', 'odp'], ['countCustomer', 'customer'], ['countPole', 'pole']].forEach(([elId, cat]) => {
      document.getElementById(elId)?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openLayerAssetListModal(cat);
      });
    });
    document.getElementById('closeLayerAssetModalBtn')?.addEventListener('click', () => document.getElementById('layerAssetModal')?.classList.add('hidden'));

    // Dock & Floating buttons
    document.getElementById('btnFitBounds')?.addEventListener('click', fitBoundsToVisible);
    document.getElementById('closeDetailBtn')?.addEventListener('click', () => document.getElementById('detailPanel')?.classList.add('hidden'));
    document.getElementById('btnQuickAdd')?.addEventListener('click', () => openAddAssetModal());
    document.getElementById('btnTableAddAsset')?.addEventListener('click', () => openAddAssetModal());
    document.getElementById('btnPickMode')?.addEventListener('click', () => {
      state.pickMode = !state.pickMode;
      document.getElementById('bnmMapWorkspace')?.classList.toggle('pick-mode-active', state.pickMode);
      document.getElementById('btnPickMode')?.classList.toggle('active', state.pickMode);
      if (state.pickMode) toast('Klik titik di peta untuk mengambil koordinat.');
    });
    document.getElementById('btnDrawCable')?.addEventListener('click', () => {
      const was = state.drawMode === 'cable';
      cancelDrawMode();
      if (!was) {
        state.drawMode = 'cable';
        document.getElementById('bnmMapWorkspace')?.classList.add('draw-cable-active');
        document.getElementById('btnDrawCable')?.classList.add('active');
        toast('Klik titik jalur kabel di peta, double-click untuk selesai.');
      }
    });
    document.getElementById('btnDrawArea')?.addEventListener('click', () => {
      const was = state.drawMode === 'area';
      cancelDrawMode();
      if (!was) {
        state.drawMode = 'area';
        document.getElementById('bnmMapWorkspace')?.classList.add('draw-cable-active');
        document.getElementById('btnDrawArea')?.classList.add('active');
        toast('Klik titik batas area di peta, double-click untuk selesai.');
      }
    });
    document.getElementById('btnMeasure')?.addEventListener('click', () => {
      const was = state.drawMode === 'measure';
      cancelDrawMode();
      if (!was) {
        state.drawMode = 'measure';
        document.getElementById('bnmMapWorkspace')?.classList.add('measure-active');
        document.getElementById('btnMeasure')?.classList.add('active');
        toast('Klik titik-titik di peta untuk mengukur jarak.');
      }
    });
    document.getElementById('btnBackupJson')?.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(buildSaveSnapshot(), null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `bnm_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast('Backup JSON ISP Maps berhasil diunduh.');
    });

    // Add/Edit Asset Modal
    document.getElementById('closeAddAssetModalBtn')?.addEventListener('click', () => document.getElementById('addAssetModal')?.classList.add('hidden'));
    document.getElementById('cancelAddAssetBtn')?.addEventListener('click', () => document.getElementById('addAssetModal')?.classList.add('hidden'));
    document.getElementById('assetCategory')?.addEventListener('change', (e) => populateAssetModalDropdowns(e.target.value));
    document.getElementById('btnPickCoordFromForm')?.addEventListener('click', () => {
      document.getElementById('addAssetModal')?.classList.add('hidden');
      state.pickMode = true;
      document.getElementById('bnmMapWorkspace')?.classList.add('pick-mode-active');
      toast('Klik lokasi aset di peta.');
    });
    document.getElementById('btnParseAssetGmaps')?.addEventListener('click', async () => {
      const url = document.getElementById('assetGmapsLink')?.value.trim();
      if (!url) return;
      const m = url.match(/(-?\d{1,2}\.\d{3,})[,\s]+(-?\d{1,3}\.\d{3,})/);
      if (m) {
        document.getElementById('assetLat').value = m[1];
        document.getElementById('assetLng').value = m[2];
        toast('Koordinat diekstrak dari tautan!');
        return;
      }
      try {
        const res = await api(`/api/resolve-gmaps?url=${encodeURIComponent(url)}`);
        if (res?.coords) {
          document.getElementById('assetLat').value = res.coords.lat;
          document.getElementById('assetLng').value = res.coords.lng;
          toast('Koordinat Google Maps berhasil diurai!');
        } else toast('Koordinat tidak ditemukan di tautan tersebut.', 'error');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('addAssetForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const cat = document.getElementById('assetCategory').value;
      const editId = document.getElementById('assetEditId').value;
      const key = CATEGORY_PLURAL[cat];
      const lat = parseFloat(document.getElementById('assetLat').value);
      const lng = parseFloat(document.getElementById('assetLng').value);
      const code = document.getElementById('assetCode').value.trim() || `${cat.toUpperCase()}-${Date.now().toString().slice(-4)}`;

      const obj = {
        id: editId || genId(cat),
        code,
        name: document.getElementById('assetName').value.trim(),
        area: document.getElementById('assetArea').value,
        status: document.getElementById('assetStatus').value,
        lat,
        lng,
        capacity: parseInt(document.getElementById('assetCapacity').value || '8', 10),
        odpCode: cat === 'customer' ? document.getElementById('assetParentId').value : undefined,
        odcCode: cat === 'odp' ? document.getElementById('assetParentId').value : undefined,
        popCode: cat === 'odc' ? document.getElementById('assetParentId').value : undefined,
        odpPort: document.getElementById('assetOdpPort').value || '',
        oltCode: document.getElementById('assetOltId').value || '',
        ponPort: document.getElementById('assetPonPort').value || '',
        rxPowerDbm: document.getElementById('assetRxPower').value ? parseFloat(document.getElementById('assetRxPower').value) : undefined,
        onuMac: document.getElementById('assetMac').value.trim(),
        phone: document.getElementById('assetPhone').value.trim(),
        address: document.getElementById('assetAddress').value.trim(),
        notes: document.getElementById('assetNotes').value.trim(),
      };

      if (editId) {
        const idx = state.data[key].findIndex((x) => String(x.id) === String(editId));
        if (idx >= 0) {
          const old = state.data[key][idx];
          syncLinkedCablesForAsset(obj.code, lat, lng, old.lat, old.lng);
          state.data[key][idx] = { ...old, ...obj };
        }
      } else {
        state.data[key].push(obj);
      }

      document.getElementById('addAssetModal')?.classList.add('hidden');
      scheduleSync(true);
      renderAll();
      toast('Aset jaringan berhasil disimpan!');
    });

    // Cable Modal
    document.getElementById('closeCableModalBtn')?.addEventListener('click', () => document.getElementById('cableModal')?.classList.add('hidden'));
    document.getElementById('cancelCableModalBtn')?.addEventListener('click', () => document.getElementById('cableModal')?.classList.add('hidden'));
    document.getElementById('cableForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const pts = state.pendingCablePoints || [];
      if (pts.length < 2) return;
      state.data.cables.push({
        id: genId('kbl'),
        name: document.getElementById('cableName').value.trim(),
        type: document.getElementById('cableType').value,
        coreCount: parseInt(document.getElementById('cableCores').value || '12', 10),
        color: document.getElementById('cableColor').value,
        notes: document.getElementById('cableNotes').value.trim(),
        points: pts,
        estLengthM: calcPolylineMeters(pts),
      });
      state.pendingCablePoints = null;
      document.getElementById('cableModal')?.classList.add('hidden');
      scheduleSync(true);
      renderAll();
      toast('Jalur kabel fiber tersimpan!');
    });

    // Area Modal
    document.getElementById('btnManageAreasFromMap')?.addEventListener('click', openAreaModal);
    document.getElementById('closeAreaModalBtn')?.addEventListener('click', () => document.getElementById('areaModal')?.classList.add('hidden'));
    document.getElementById('btnDrawPolygonForArea')?.addEventListener('click', () => {
      document.getElementById('areaModal')?.classList.add('hidden');
      document.getElementById('btnDrawArea')?.click();
    });
    document.getElementById('areaForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('areaName').value.trim();
      const color = document.getElementById('areaColor').value;
      if (!name) return;
      state.data.areas.push({
        id: genId('area'),
        code: name.slice(0, 6).toUpperCase(),
        name,
        color,
        polygon: state.pendingAreaPolygon || [],
      });
      state.pendingAreaPolygon = null;
      e.target.reset();
      scheduleSync(true);
      openAreaModal();
      renderAll();
    });

    // Asset Table tabs & filters
    document.querySelectorAll('#assetTableTabs [data-asset-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        state.activeAssetTab = b.getAttribute('data-asset-tab');
        document.querySelectorAll('#assetTableTabs .oms-tab-btn').forEach((x) => x.classList.toggle('active', x === b));
        renderAssetTable();
      });
    });
    document.getElementById('assetTableSearch')?.addEventListener('input', renderAssetTable);
    document.getElementById('assetTableAreaFilter')?.addEventListener('change', renderAssetTable);
    document.getElementById('cableSubtypeFilter')?.addEventListener('change', renderAssetTable);
    document.getElementById('btnBulkDeleteAssets')?.addEventListener('click', () => {
      const ids = new Set(Array.from(document.querySelectorAll('.asset-bulk-cb:checked')).map((c) => c.value));
      if (!ids.size || !confirm(`Hapus ${ids.size} aset terpilih?`)) return;
      const key = CATEGORY_PLURAL[state.activeAssetTab];
      state.data[key] = (state.data[key] || []).filter((x) => !ids.has(String(x.id)));
      scheduleSync(true);
      renderAll();
    });
    document.getElementById('btnExportExcel')?.addEventListener('click', exportAssetsToExcel);
    document.getElementById('btnExportKmz')?.addEventListener('click', exportAssetsToKmz);

    // Import Modal & Custom Marker Icons
    document.getElementById('btnCustomMarkerIcons')?.addEventListener('click', openCustomIconsModal);
    document.getElementById('closeMarkerIconsBtn')?.addEventListener('click', () => document.getElementById('markerIconsModal')?.classList.add('hidden'));
    const openImp = () => {
      const sel = document.getElementById('importAreaId');
      if (sel) sel.innerHTML = '<option value="">Auto / None</option>' + getAccessibleAreasList().map((a) => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
      document.getElementById('importModal')?.classList.remove('hidden');
    };
    document.getElementById('btnImportMapsData')?.addEventListener('click', openImp);
    document.getElementById('btnOpenImportModalFromTable')?.addEventListener('click', openImp);
    document.getElementById('closeImportModalBtn')?.addEventListener('click', () => document.getElementById('importModal')?.classList.add('hidden'));

    const switchImpTab = (t) => {
      ['Excel', 'Kmz', 'Backup'].forEach((k) => {
        document.getElementById(`impTab${k}`)?.classList.toggle('active', k === t);
        document.getElementById(`impPanel${k}`)?.classList.toggle('hidden', k !== t);
      });
    };
    document.getElementById('impTabExcel')?.addEventListener('click', () => switchImpTab('Excel'));
    document.getElementById('impTabKmz')?.addEventListener('click', () => switchImpTab('Kmz'));
    document.getElementById('impTabBackup')?.addEventListener('click', () => switchImpTab('Backup'));
    document.getElementById('btnRunImportExcel')?.addEventListener('click', runExcelImport);
    document.getElementById('btnRunImportKmz')?.addEventListener('click', runKmzImport);
    document.getElementById('btnRunImportJson')?.addEventListener('click', async () => {
      const f = document.getElementById('importMapsJsonFile')?.files?.[0];
      if (!f) return toast('Pilih file JSON terlebih dahulu.', 'error');
      const mode = document.getElementById('importMapsJsonMode')?.value || 'merge';
      const backup = JSON.parse(await f.text());
      await api('/api/maps/import-backup', { method: 'POST', body: JSON.stringify({ mode, backup }) });
      document.getElementById('importJsonStatus').textContent = 'Backup berhasil diimport ke server!';
      await reloadFromServer();
      toast('Import backup JSON peta selesai!');
    });

    // OLT controls & modal
    document.getElementById('btnAddOlt')?.addEventListener('click', () => {
      document.getElementById('oltEditId').value = '';
      document.getElementById('oltForm')?.reset();
      document.getElementById('oltPopId').innerHTML = state.data.pops.map((p) => `<option value="${esc(p.id)}">${esc(p.code)} — ${esc(p.name)}</option>`).join('');
      document.getElementById('oltModal')?.classList.remove('hidden');
    });
    document.getElementById('closeOltModalBtn')?.addEventListener('click', () => document.getElementById('oltModal')?.classList.add('hidden'));
    document.getElementById('cancelOltModalBtn')?.addEventListener('click', () => document.getElementById('oltModal')?.classList.add('hidden'));
    document.getElementById('oltBrand')?.addEventListener('change', (e) => {
      const pr = OLT_VENDOR_PRESETS[e.target.value];
      if (pr && !document.getElementById('oltEditId').value) {
        document.getElementById('oltPort').value = pr.port;
        document.getElementById('oltPonCount').value = pr.ponCount;
        document.getElementById('oltProtocol').value = pr.protocol;
      }
    });
    document.getElementById('oltForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = document.getElementById('oltEditId').value;
      const popId = document.getElementById('oltPopId').value;
      const pop = state.data.pops.find((p) => String(p.id) === String(popId));
      const oltObj = {
        id: editId || genId('olt'),
        name: document.getElementById('oltName').value.trim(),
        popId,
        area: pop?.area || '',
        brand: document.getElementById('oltBrand').value,
        protocol: document.getElementById('oltProtocol').value,
        ip: document.getElementById('oltIp').value.trim(),
        port: parseInt(document.getElementById('oltPort').value || '80', 10),
        username: document.getElementById('oltUsername').value.trim(),
        password: document.getElementById('oltPassword').value,
        ponCount: parseInt(document.getElementById('oltPonCount').value || '8', 10),
        status: 'checking',
      };
      if (editId) {
        const idx = state.data.olts.findIndex((o) => o.id === editId);
        if (idx >= 0) state.data.olts[idx] = { ...state.data.olts[idx], ...oltObj };
      } else {
        state.data.olts.push(oltObj);
      }
      document.getElementById('oltModal')?.classList.add('hidden');
      renderOltView();
      await BNMModule.syncOlt(oltObj.id);
    });
    document.getElementById('btnSyncAllOlts')?.addEventListener('click', async () => {
      for (const o of state.data.olts) await BNMModule.syncOlt(o.id);
    });
    document.getElementById('btnCopyPonRedaman')?.addEventListener('click', copyAllPonRedamanImage);
    ['oltSelect', 'oltFilterPon', 'oltFilterStatus', 'oltFilterRedaman'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', renderOltView);
    });
    document.getElementById('oltOnuSearch')?.addEventListener('input', renderOltView);

    document.getElementById('closeEditOnuModalBtn')?.addEventListener('click', () => document.getElementById('editOnuModal')?.classList.add('hidden'));
    document.getElementById('cancelEditOnuBtn')?.addEventListener('click', () => document.getElementById('editOnuModal')?.classList.add('hidden'));
    document.getElementById('editOnuForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const oltId = document.getElementById('editOnuOltId').value;
      const onuId = document.getElementById('editOnuId').value;
      const mac = document.getElementById('editOnuMac').value;
      const newName = document.getElementById('editOnuNewName').value.trim();
      const olt = state.data.olts.find((o) => o.id === oltId);
      if (!olt || !newName) return;
      const onu = (olt.onus || []).find((u) => u.mac === mac || u.onuId === onuId);
      if (onu) onu.name = newName;
      if (document.getElementById('editOnuPushToOlt')?.checked) {
        const res = await api('/api/olt/rename-onu', {
          method: 'POST',
          body: JSON.stringify({ ...olt, onuId, mac, newName }),
        });
        toast(res.reason || 'Nama ONU diperbarui.');
      }
      document.getElementById('editOnuModal')?.classList.add('hidden');
      scheduleSync(true);
      renderOltView();
    });
  }

  async function reloadFromServer() {
    if (state.loadingPromise) return state.loadingPromise;
    state.loadingPromise = (async () => {
      try {
        const res = await api('/api/state');
        if (res && (res.state || res.data)) {
          normalizeIncomingState(res.state || res.data);
        }
        state.loaded = true;
        loadLayerPrefs();
        initLeafletMap();
        renderAll();
      } catch (err) {
        toast(`Gagal memuat data ISP Maps: ${err.message}`, 'error');
      } finally {
        state.loadingPromise = null;
      }
    })();
    return state.loadingPromise;
  }

  const BNMModule = (global.BNMModule = {
    async onUserSessionReady() {
      bindEvents();
    },
    async onNavigate(viewName, extra = null) {
      bindEvents();
      if (!state.loaded) await reloadFromServer();
      if (viewName === 'maps-network') {
        initLeafletMap();
        [60, 280, 550].forEach((ms) => {
          setTimeout(() => {
            if (OMS.router.getCurrentView() === 'maps-network') {
              state.map?.invalidateSize();
              if (ms === 280) renderMapMarkersOnly();
            }
          }, ms);
        });
      } else if (viewName === 'maps-assets') {
        if (extra?.assetTab && CATEGORY_PLURAL[extra.assetTab]) {
          state.activeAssetTab = extra.assetTab;
          document.querySelectorAll('#assetTableTabs .oms-tab-btn').forEach((x) => {
            x.classList.toggle('active', x.getAttribute('data-asset-tab') === extra.assetTab);
          });
        }
        renderAssetTable();
      } else if (viewName === 'maps-olt') {
        renderOltView();
      } else if (viewName === 'pop-inventory' && global.PopInventoryModule) {
        await global.PopInventoryModule.init();
      }
      if (typeof global.refreshLucideIcons === 'function') global.refreshLucideIcons();
    },
    invalidateMapSize() {
      state.map?.invalidateSize();
    },
    reloadFromServer,
    getPops() {
      return getVisibleAssets(state.data.pops);
    },
    flyTo(cat, id) {
      const res = findAssetById(id);
      if (!res) return;
      OMS.router.navigate('maps-network').then(() => {
        setTimeout(() => {
          focusOnAsset(Number(res.item.lat), Number(res.item.lng), res.item.name);
          openDetailPanel(res.category, res.item);
        }, 160);
      });
    },
    openEditAsset(cat, id) {
      const res = findAssetById(id);
      if (!res) return;
      const it = res.item;
      document.getElementById('assetEditId').value = it.id;
      document.getElementById('assetCategory').value = cat;
      document.getElementById('addAssetModalTitle').textContent = `Edit ${cat.toUpperCase()}: ${it.name}`;
      populateAssetModalDropdowns(cat, it.area, it.odpCode || it.odcCode || it.popCode);
      document.getElementById('assetCode').value = it.code || '';
      document.getElementById('assetName').value = it.name || '';
      document.getElementById('assetStatus').value = it.status || 'Online';
      document.getElementById('assetLat').value = it.lat || '';
      document.getElementById('assetLng').value = it.lng || '';
      document.getElementById('assetCapacity').value = it.capacity || 8;
      document.getElementById('assetOdpPort').value = it.odpPort || '';
      document.getElementById('assetOltId').value = it.oltCode || '';
      document.getElementById('assetPonPort').value = it.ponPort || '';
      document.getElementById('assetRxPower').value = it.rxPowerDbm ?? '';
      document.getElementById('assetMac').value = it.onuMac || '';
      document.getElementById('assetPhone').value = it.phone || '';
      document.getElementById('assetAddress').value = it.address || '';
      document.getElementById('assetNotes').value = it.notes || '';
      document.getElementById('addAssetModal')?.classList.remove('hidden');
    },
    deleteAsset(cat, id) {
      if (!confirm('Hapus aset ini dari ISP Maps?')) return;
      const key = CATEGORY_PLURAL[cat];
      state.data[key] = (state.data[key] || []).filter((x) => String(x.id) !== String(id));
      document.getElementById('detailPanel')?.classList.add('hidden');
      scheduleSync(true);
      renderAll();
      toast('Aset dihapus dari ISP Maps.');
    },
    openAddCustomerFromOdp(odpId, preferredPort) {
      const res = findAssetById(odpId);
      if (!res) return;
      openAddAssetModal('customer');
      const odp = res.item;
      if (odp.area) document.getElementById('assetArea').value = odp.area;
      document.getElementById('assetParentId').value = odp.code;
      const portSel = document.getElementById('assetOdpPort');
      if (portSel) {
        portSel.innerHTML = Array.from({ length: odp.capacity || 8 }, (_, idx) => `<option value="Port ${idx + 1}">Port ${idx + 1}</option>`).join('');
        if (preferredPort) portSel.value = preferredPort;
      }
      toast(`Menambah pelanggan pada ${odp.code} (${preferredPort})`);
    },
    deleteArea(areaId) {
      if (!confirm('Hapus scope wilayah ini?')) return;
      state.data.areas = state.data.areas.filter((a) => String(a.id) !== String(areaId));
      scheduleSync(true);
      openAreaModal();
      renderAll();
    },
    async syncOlt(oltId) {
      const olt = state.data.olts.find((o) => o.id === oltId);
      if (!olt) return;
      toast(`Menyinkronkan OLT ${olt.name}...`);
      try {
        const res = await api('/api/olt/sync', { method: 'POST', body: JSON.stringify(olt) });
        olt.status = res.online ? 'active' : 'offline';
        olt.latencyMs = res.latencyMs || 0;
        olt.lastSync = new Date().toLocaleTimeString('id-ID');
        olt.lastError = res.authenticated ? '' : (res.reason || '');
        if (Array.isArray(res.onus) && res.onus.length > 0) olt.onus = res.onus;
        scheduleSync();
        renderOltView();
        toast(res.reason || `Sync ${olt.name} selesai`);
      } catch (err) {
        olt.status = 'offline';
        olt.lastError = err.message;
        renderOltView();
        toast(err.message, 'error');
      }
    },
    editOlt(oltId) {
      const o = state.data.olts.find((x) => x.id === oltId);
      if (!o) return;
      document.getElementById('oltEditId').value = o.id;
      document.getElementById('oltName').value = o.name;
      document.getElementById('oltPopId').innerHTML = state.data.pops.map((p) => `<option value="${esc(p.id)}">${esc(p.code)} — ${esc(p.name)}</option>`).join('');
      document.getElementById('oltPopId').value = o.popId || '';
      document.getElementById('oltBrand').value = o.brand || 'HSGQ';
      document.getElementById('oltProtocol').value = o.protocol || 'HTTP';
      document.getElementById('oltIp').value = o.ip || '';
      document.getElementById('oltPort').value = o.port || 80;
      document.getElementById('oltUsername').value = o.username || 'admin';
      document.getElementById('oltPassword').value = o.password || '';
      document.getElementById('oltPonCount').value = o.ponCount || 8;
      document.getElementById('oltModal')?.classList.remove('hidden');
    },
    deleteOlt(oltId) {
      if (!confirm('Hapus konfigurasi OLT ini?')) return;
      state.data.olts = state.data.olts.filter((o) => o.id !== oltId);
      scheduleSync(true);
      renderOltView();
    },
    openRenameOnu(oltId, onuId, mac, currentName) {
      document.getElementById('editOnuOltId').value = oltId;
      document.getElementById('editOnuId').value = onuId;
      document.getElementById('editOnuMac').value = mac;
      document.getElementById('editOnuNewName').value = currentName;
      document.getElementById('editOnuInfoLabel').textContent = `${onuId} • ${mac}`;
      document.getElementById('editOnuModal')?.classList.remove('hidden');
    },
  });
})(window);
