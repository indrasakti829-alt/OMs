'use strict';

const express = require('express');
const router = express.Router();

const {
  mapsSupabase,
  isMapsConfigured,
  loadBnmState,
  saveBnmState,
} = require('../services/supabase.service');
const oltService = require('../services/olt.service');
const {
  normalizeRole,
  hasPermission,
  hasAnyPermission,
  getAllowedAreas,
  toBnmUiRole,
} = require('../config/permissions');
const {
  asyncHandler,
  authenticateToken,
  writeActivityLog,
} = require('../middleware/auth');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');

const BNM_ARRAY_KEYS = [
  'areas',
  'olts',
  'pops',
  'odcs',
  'odps',
  'customers',
  'cables',
  'oltOdcLinks',
  'pendingApprovals',
  'auditLogs',
];

function extractMapsStatePayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.maps && raw.maps.state && typeof raw.maps.state === 'object') {
    return raw.maps.state;
  }
  if (raw.payload && typeof raw.payload === 'object' && (Array.isArray(raw.payload.pops) || Array.isArray(raw.payload.customers) || Array.isArray(raw.payload.odps))) {
    return raw.payload;
  }
  if (raw.data && typeof raw.data === 'object' && (Array.isArray(raw.data.pops) || Array.isArray(raw.data.customers) || Array.isArray(raw.data.odps))) {
    return raw.data;
  }
  if (raw.state && typeof raw.state === 'object' && (Array.isArray(raw.state.pops) || Array.isArray(raw.state.customers))) {
    return raw.state;
  }
  return raw;
}

function mergeArrayById(existingArr = [], incomingArr = [], keyField = 'id') {
  const map = new Map();
  const order = [];
  for (const item of existingArr) {
    if (!item || typeof item !== 'object') continue;
    const k = item[keyField] ? String(item[keyField]) : JSON.stringify(item);
    map.set(k, item);
    order.push(k);
  }
  let added = 0;
  let updated = 0;
  for (const item of incomingArr) {
    if (!item || typeof item !== 'object') continue;
    const k = item[keyField] ? String(item[keyField]) : JSON.stringify(item);
    if (map.has(k)) {
      map.set(k, { ...map.get(k), ...item });
      updated++;
    } else {
      map.set(k, item);
      order.push(k);
      added++;
    }
  }
  return {
    items: order.map((k) => map.get(k)),
    added,
    updated,
  };
}

function mergeAreaScopedCollection(serverArr = [], clientArr = [], allowedAreaSet) {
  const safeServer = Array.isArray(serverArr) ? serverArr : [];
  const safeClient = Array.isArray(clientArr) ? clientArr : [];

  const preservedOutsideArea = safeServer.filter((item) => {
    const a = String(item?.areaId || item?.area_id || item?.area || '').trim().toLowerCase();
    return a && !allowedAreaSet.has(a);
  });

  const insideFromClient = safeClient.filter((item) => {
    const a = String(item?.areaId || item?.area_id || item?.area || '').trim().toLowerCase();
    return !a || allowedAreaSet.has(a);
  });

  return [...preservedOutsideArea, ...insideFromClient];
}

router.use(
  ['/state', '/maps', '/olt', '/check-olt', '/resolve-gmaps'],
  authenticateToken
);

router.get(
  '/state',
  requirePermission('maps.view'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const loaded = await loadBnmState(wsId);
    const stateObj = loaded.state || loaded.data || null;
    res.json({
      ok: true,
      configured: isMapsConfigured,
      updatedAt: loaded.updatedAt,
      state: stateObj,
      data: stateObj,
      rbac: {
        role: normalizeRole(req.user.role),
        uiRole: toBnmUiRole(req.user.role),
        permissions: req.user.permissions || [],
        areas: getAllowedAreas(req.user) || ['ALL'],
        username: req.user.username,
      },
    });
  })
);

router.post(
  '/state',
  requireAnyPermission([
    'maps.customer.edit',
    'maps.odp_odc.edit',
    'maps.dropcore.edit',
    'maps.backbone.edit',
    'maps.area.manage',
    'maps.delete',
    'maps.import',
    'maps.icons',
    'maps.approvals.review',
    'olt.manage',
    'olt.sync',
  ]),
  asyncHandler(async (req, res) => {
    if (!isMapsConfigured) {
      return res.status(503).json({ ok: false, error: 'Database Maps/Supabase belum dikonfigurasi' });
    }
    const wsId = req.user.workspace_id || 1;
    const incoming = extractMapsStatePayload(req.body);
    if (!incoming || typeof incoming !== 'object') {
      return res.status(400).json({ ok: false, error: 'Payload state peta tidak valid' });
    }

    const current = await loadBnmState(wsId);
    const serverData = current.state || {};
    const role = normalizeRole(req.user.role);
    const allowedAreas = getAllowedAreas(req.user);
    const areaRestricted = role !== 'superadmin' && role !== 'admin_network' && Array.isArray(allowedAreas) && allowedAreas.length > 0;
    const areaSet = new Set((allowedAreas || []).map((a) => a.toLowerCase()));

    const nextData = {
      ...serverData,
      ...incoming,
    };

    for (const k of BNM_ARRAY_KEYS) {
      if (!Array.isArray(incoming[k])) {
        nextData[k] = Array.isArray(serverData[k]) ? serverData[k] : [];
      }
    }

    if (!hasPermission(req.user, 'maps.area.manage')) {
      nextData.areas = serverData.areas || [];
    }
    if (!hasPermission(req.user, 'maps.icons')) {
      nextData.customMarkerIcons = serverData.customMarkerIcons || {};
    }
    if (!hasAnyPermission(req.user, ['olt.manage', 'olt.sync'])) {
      nextData.olts = serverData.olts || [];
      nextData.oltOdcLinks = serverData.oltOdcLinks || [];
    }
    if (!hasAnyPermission(req.user, ['maps.backbone.edit', 'maps.dropcore.edit', 'maps.customer.edit', 'maps.odp_odc.edit'])) {
      nextData.cables = serverData.cables || [];
    }

    if (areaRestricted) {
      for (const k of ['pops', 'odcs', 'odps', 'customers', 'cables']) {
        nextData[k] = mergeAreaScopedCollection(serverData[k], nextData[k], areaSet);
      }
    }

    const saved = await saveBnmState(wsId, nextData);
    res.json({
      ok: true,
      updatedAt: saved.updatedAt,
    });
  })
);

router.post(
  '/maps/import-backup',
  requirePermission('maps.import'),
  asyncHandler(async (req, res) => {
    if (!isMapsConfigured) {
      return res.status(503).json({ ok: false, error: 'Database Supabase belum dikonfigurasi' });
    }
    const wsId = req.user.workspace_id || 1;
    const mode = req.body?.mode === 'replace' ? 'replace' : 'merge';
    const rawBackup = req.body?.backup || req.body;
    const incomingState = extractMapsStatePayload(rawBackup);

    if (!incomingState || typeof incomingState !== 'object') {
      return res.status(400).json({ ok: false, error: 'Format file backup JSON peta tidak valid' });
    }

    const hasValidMapsKey = ['pops', 'odcs', 'odps', 'customers', 'cables', 'olts', 'areas'].some((k) =>
      Array.isArray(incomingState[k])
    );
    if (!hasValidMapsKey) {
      return res.status(400).json({ ok: false, error: 'File JSON tidak memuat koleksi data ISP Maps (pops/odcs/odps/customers/cables/olts)' });
    }

    const current = await loadBnmState(wsId);
    const serverData = current.state || {};
    const stats = {};
    let resultData;

    if (mode === 'replace') {
      resultData = { ...serverData, ...incomingState };
      for (const k of BNM_ARRAY_KEYS) {
        if (!Array.isArray(resultData[k])) resultData[k] = [];
        stats[k] = { replacedCount: resultData[k].length };
      }
    } else {
      resultData = { ...serverData };
      for (const k of BNM_ARRAY_KEYS) {
        const merged = mergeArrayById(serverData[k] || [], Array.isArray(incomingState[k]) ? incomingState[k] : []);
        resultData[k] = merged.items;
        stats[k] = { added: merged.added, updated: merged.updated, total: merged.items.length };
      }
      if (incomingState.customMarkerIcons && typeof incomingState.customMarkerIcons === 'object') {
        resultData.customMarkerIcons = {
          ...(serverData.customMarkerIcons || {}),
          ...incomingState.customMarkerIcons,
        };
      }
    }

    const auditLogs = Array.isArray(resultData.auditLogs) ? resultData.auditLogs : [];
    auditLogs.unshift({
      id: `audit-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actor: req.user.username,
      role: req.user.role,
      action: mode === 'replace' ? 'IMPORT_REPLACE_BACKUP' : 'IMPORT_MERGE_BACKUP',
      detail: `Import backup ISP Maps (${mode}) melalui Office Management System`,
    });
    resultData.auditLogs = auditLogs.slice(0, 500);

    const saved = await saveBnmState(wsId, resultData);

    let importedPopDevices = 0;
    const incomingPopDevices = rawBackup?.maps?.pop_devices || rawBackup?.pop_devices;
    if (Array.isArray(incomingPopDevices) && incomingPopDevices.length > 0 && mapsSupabase) {
      for (const pd of incomingPopDevices) {
        if (!pd || !pd.pop_id || !(pd.device_name || pd.name)) continue;
        const row = {
          ...pd,
          id: pd.id || `pdev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          device_name: pd.device_name || pd.name,
          category: pd.category || pd.device_type || 'Lainnya',
          workspace_id: wsId,
        };
        const { error } = await mapsSupabase.from('pop_devices').upsert(row, { onConflict: 'id' });
        if (!error) importedPopDevices++;
      }
    }

    await writeActivityLog({
      user: req.user,
      module: 'maps',
      workspace_id: wsId,
      action_type: 'SYNC',
      target: 'bnm_app_state',
      detail: `Import backup ISP Maps (${mode}): ${resultData.customers.length} pelanggan, ${resultData.odps.length} ODP, ${resultData.odcs.length} ODC, ${resultData.pops.length} POP${importedPopDevices ? `, ${importedPopDevices} perangkat POP` : ''}`,
    });

    res.json({
      ok: true,
      mode,
      updatedAt: saved.updatedAt,
      stats,
      importedPopDevices,
    });
  })
);

router.post(
  '/olt/sync',
  requirePermission('olt.sync'),
  asyncHandler(async (req, res) => {
    const result = await oltService.handleOltSync(req.body || {});
    if (result.status === 200 && result.payload?.online) {
      await writeActivityLog({
        user: req.user,
        module: 'maps',
        workspace_id: req.user.workspace_id,
        action_type: 'SYNC',
        target: `${req.body?.ip || '-'}:${req.body?.port || 80}`,
        detail: `Sync OLT ${req.body?.brand || ''} -> ${result.payload.onus?.length || 0} ONU`,
      });
    }
    res.status(result.status).json(result.payload);
  })
);

router.post(
  '/olt/rename-onu',
  requirePermission('olt.manage'),
  asyncHandler(async (req, res) => {
    const result = await oltService.handleRenameOnu(req.body || {});
    if (result.status === 200) {
      await writeActivityLog({
        user: req.user,
        module: 'maps',
        workspace_id: req.user.workspace_id,
        action_type: 'EDIT',
        target: String(req.body?.onuId || req.body?.mac || '-'),
        detail: `Rename ONU ke "${req.body?.newName || req.body?.name || ''}" (${result.payload?.ok ? 'Berhasil' : 'Catatan lokal'})`,
      });
    }
    res.status(result.status).json(result.payload);
  })
);

router.post(
  '/check-olt',
  requirePermission('olt.view'),
  asyncHandler(async (req, res) => {
    const result = await oltService.handleCheckOlt(req.body || {});
    res.status(result.status).json(result.payload);
  })
);

router.get(
  '/resolve-gmaps',
  requirePermission('maps.view'),
  asyncHandler(async (req, res) => {
    const targetUrl = String(req.query?.url || '').trim();
    if (!targetUrl) {
      return res.status(400).json({ error: 'Parameter url wajib diisi' });
    }
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return res.status(400).json({ error: 'Format URL tidak valid' });
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || oltService.isBlockedHost(parsed.hostname)) {
      return res.status(400).json({ error: 'Host atau protokol URL tidak diizinkan' });
    }
    try {
      const result = await oltService.resolveGoogleMapsUrl(targetUrl);
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: err.message || 'Gagal mengurai tautan Google Maps' });
    }
  })
);

module.exports = router;
