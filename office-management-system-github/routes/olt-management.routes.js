'use strict';

const express = require('express');
const router = express.Router();

const { supabase } = require('../services/supabase.service');
const { hasPermission, normalizeRole } = require('../config/permissions');
const {
  asyncHandler,
  authenticateToken,
  writeActivityLog,
} = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const cliEngine = require('../services/olt-cli-engine.service');

const DEFAULT_BRANDS = [
  { name: 'ZTE', code: 'ZTE', manufacturer: 'ZTE Corporation', description: 'OLT ZTE GPON/EPON (C300, C320, C100, dll.)' },
  { name: 'C-DATA', code: 'CDATA', manufacturer: 'C-DATA Technology', description: 'OLT C-DATA FD Series GPON/EPON' },
  { name: 'Hioso', code: 'HIOSO', manufacturer: 'Hioso / HSGQ', description: 'OLT Hioso & HSGQ Series' },
  { name: 'Huawei', code: 'HUAWEI', manufacturer: 'Huawei Technologies', description: 'OLT Huawei MA5600/MA5800 Series' },
  { name: 'Fiberhome', code: 'FIBERHOME', manufacturer: 'FiberHome Telecommunication', description: 'OLT Fiberhome AN5516/AN6000 Series' },
];

const DEFAULT_CLI_CATEGORIES = [
  { category_name: 'System Information', description: 'Informasi sistem, uptime, CPU & memori OLT' },
  { category_name: 'Device Information', description: 'Informasi chassis, board, card & versi firmware' },
  { category_name: 'PON Information', description: 'Status & konfigurasi port PON' },
  { category_name: 'ONU / ONT Information', description: 'Daftar & detail ONU/ONT terhubung' },
  { category_name: 'ONU Registration', description: 'Autofind, registrasi & otorisasi ONU baru' },
  { category_name: 'Optical Power', description: 'Pembacaan daya optik OLT & ONU' },
  { category_name: 'RX / TX Power', description: 'Monitoring redaman RX dan TX optik' },
  { category_name: 'ONU Status', description: 'Status online, offline, LOS & dying-gasp ONU' },
  { category_name: 'ONU Configuration', description: 'Konfigurasi profil & parameter ONU' },
  { category_name: 'VLAN Configuration', description: 'Pengaturan VLAN uplink & service port' },
  { category_name: 'DBA Profile', description: 'Profil bandwidth & alokasi DBA' },
  { category_name: 'Traffic Monitoring', description: 'Monitoring trafik throughput port PON & uplink' },
  { category_name: 'Alarm Monitoring', description: 'Daftar alarm aktif & riwayat gangguan perangkat' },
  { category_name: 'Interface Monitoring', description: 'Status interface uplink GE/10GE & SFP' },
  { category_name: 'Configuration Backup', description: 'Tampilkan & simpan konfigurasi OLT' },
  { category_name: 'Custom Commands', description: 'Perintah CLI kustom tambahan administrator' },
];

async function ensureDefaults(workspaceId) {
  const [{ data: existingBrands }, { data: existingCats }] = await Promise.all([
    supabase.from('olt_brands').select('id').eq('workspace_id', workspaceId).limit(1),
    supabase.from('olt_cli_categories').select('id').eq('workspace_id', workspaceId).limit(1),
  ]);

  if (!existingBrands || existingBrands.length === 0) {
    await supabase.from('olt_brands').insert(
      DEFAULT_BRANDS.map((b) => ({ ...b, workspace_id: workspaceId, status: 'active' }))
    );
  }
  if (!existingCats || existingCats.length === 0) {
    await supabase.from('olt_cli_categories').insert(
      DEFAULT_CLI_CATEGORIES.map((c) => ({ ...c, workspace_id: workspaceId, status: 'active' }))
    );
  }
}

function sanitizeDevice(dev, canSeeUsername = false) {
  let username = '';
  let hasPassword = false;
  if (dev.encrypted_credentials) {
    try {
      const dec = cliEngine.decryptCredentials(dev.encrypted_credentials);
      username = canSeeUsername ? (dec.username || '') : '';
      hasPassword = Boolean(dec.password);
    } catch (_) {
      hasPassword = true;
    }
  }
  const { encrypted_credentials: _drop, ...safe } = dev;
  return {
    ...safe,
    username,
    has_password: hasPassword,
  };
}

// ==================== BOOTSTRAP & DASHBOARD ====================
router.get(
  '/bootstrap',
  authenticateToken,
  requirePermission('olt_cli.view'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    await ensureDefaults(wsId);

    const [brandsRes, modelsRes, fwRes, devRes, catRes, cmdRes, execLogRes, connLogRes] = await Promise.all([
      supabase.from('olt_brands').select('*').eq('workspace_id', wsId).order('name', { ascending: true }),
      supabase.from('olt_models').select('*').eq('workspace_id', wsId).order('model_name', { ascending: true }),
      supabase.from('olt_firmware_profiles').select('*').eq('workspace_id', wsId).order('id', { ascending: false }),
      supabase.from('olt_devices').select('*').eq('workspace_id', wsId).order('id', { ascending: false }),
      supabase.from('olt_cli_categories').select('*').eq('workspace_id', wsId).order('category_name', { ascending: true }),
      supabase.from('olt_cli_commands').select('*').eq('workspace_id', wsId).order('id', { ascending: false }),
      supabase.from('olt_cli_execution_logs').select('*').eq('workspace_id', wsId).order('id', { ascending: false }).limit(80),
      supabase.from('olt_connection_logs').select('*').eq('workspace_id', wsId).order('id', { ascending: false }).limit(60),
    ]);

    if (brandsRes.error) throw brandsRes.error;
    if (modelsRes.error) throw modelsRes.error;
    if (devRes.error) throw devRes.error;

    const brands = brandsRes.data || [];
    const models = modelsRes.data || [];
    const firmwareProfiles = fwRes.data || [];
    const categories = catRes.data || [];
    const commands = cmdRes.data || [];
    const canManageDevices = hasPermission(req.user, 'olt_cli.manage_devices');

    const brandMap = new Map(brands.map((b) => [Number(b.id), b.name]));
    const modelMap = new Map(models.map((m) => [Number(m.id), m.model_name]));
    const catMap = new Map(categories.map((c) => [Number(c.id), c.category_name]));

    const devices = (devRes.data || []).map((d) => ({
      ...sanitizeDevice(d, canManageDevices),
      brand_name: brandMap.get(Number(d.brand_id)) || '-',
      model_name: modelMap.get(Number(d.model_id)) || '-',
    }));

    const enrichedCommands = commands.map((c) => ({
      ...c,
      brand_name: brandMap.get(Number(c.brand_id)) || '-',
      model_name: modelMap.get(Number(c.model_id)) || '-',
      category_name: catMap.get(Number(c.category_id)) || 'Custom Commands',
    }));

    const isSuper = normalizeRole(req.user.role) === 'superadmin';
    const activeSessions = cliEngine.listUserSessions(req.user.id, isSuper);

    // Status aktual (perangkat belum terhubung = not_connected / unknown, tidak pernah dianggap online palsu)
    const uniquePops = new Set(devices.map((d) => String(d.pop_name || d.pop_id || '').trim()).filter(Boolean));
    const stats = {
      totalOlt: devices.length,
      onlineOlt: devices.filter((d) => d.status === 'online').length,
      offlineOlt: devices.filter((d) => d.status === 'offline').length,
      notConnectedOlt: devices.filter((d) => d.status === 'not_connected' || d.status === 'unknown' || !d.status).length,
      totalPop: uniquePops.size,
      totalBrands: brands.length,
      totalModels: models.length,
      totalCommands: commands.filter((c) => c.status === 'active').length,
      activeSessionsCount: activeSessions.length,
    };

    res.json({
      brands,
      models: models.map((m) => ({ ...m, brand_name: brandMap.get(Number(m.brand_id)) || '-' })),
      firmwareProfiles,
      devices,
      categories,
      commands: enrichedCommands,
      executionLogs: hasPermission(req.user, 'olt_cli.logs') ? (execLogRes.data || []) : [],
      connectionLogs: hasPermission(req.user, 'olt_cli.logs') ? (connLogRes.data || []) : [],
      activeSessions,
      stats,
    });
  })
);

// ==================== BRAND MANAGEMENT ====================
router.post(
  '/brands',
  authenticateToken,
  requirePermission('olt_cli.manage_brands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const code = String(b.code || name).trim().toUpperCase().replace(/\s+/g, '_');
    if (!name || !code) return res.status(400).json({ error: 'Nama dan kode merek wajib diisi.' });

    const { data, error } = await supabase
      .from('olt_brands')
      .insert({
        workspace_id: wsId,
        name,
        code,
        manufacturer: String(b.manufacturer || '').trim(),
        description: String(b.description || '').trim(),
        status: b.status === 'inactive' ? 'inactive' : 'active',
      })
      .select()
      .single();
    if (error) {
      if (String(error.code) === '23505') return res.status(409).json({ error: `Kode merek "${code}" sudah ada.` });
      throw error;
    }
    await writeActivityLog(req.user, 'olt_management', 'BRAND_CREATE', code, `Menambah merek OLT: ${name}`);
    res.status(201).json({ brand: data });
  })
);

router.put(
  '/brands/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_brands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const id = Number(req.params.id);
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const code = String(b.code || '').trim().toUpperCase().replace(/\s+/g, '_');
    if (!name || !code) return res.status(400).json({ error: 'Nama dan kode merek wajib diisi.' });

    const { data, error } = await supabase
      .from('olt_brands')
      .update({
        name,
        code,
        manufacturer: String(b.manufacturer || '').trim(),
        description: String(b.description || '').trim(),
        status: b.status === 'inactive' ? 'inactive' : 'active',
      })
      .eq('id', id)
      .eq('workspace_id', wsId)
      .select()
      .single();
    if (error) throw error;
    res.json({ brand: data });
  })
);

router.delete(
  '/brands/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_brands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const id = Number(req.params.id);
    const [{ data: usedModels }, { data: usedDevs }] = await Promise.all([
      supabase.from('olt_models').select('id').eq('workspace_id', wsId).eq('brand_id', id).limit(1),
      supabase.from('olt_devices').select('id').eq('workspace_id', wsId).eq('brand_id', id).limit(1),
    ]);
    if ((usedModels && usedModels.length > 0) || (usedDevs && usedDevs.length > 0)) {
      return res.status(409).json({ error: 'Merek sedang digunakan oleh model atau perangkat OLT. Nonaktifkan saja atau hapus relasinya terlebih dahulu.' });
    }
    const { error } = await supabase.from('olt_brands').delete().eq('id', id).eq('workspace_id', wsId);
    if (error) throw error;
    res.json({ ok: true });
  })
);

// ==================== MODEL & FIRMWARE PROFILE MANAGEMENT ====================
router.post(
  '/models',
  authenticateToken,
  requirePermission('olt_cli.manage_brands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const b = req.body || {};
    const brandId = Number(b.brand_id);
    const modelName = String(b.model_name || '').trim();
    const modelCode = String(b.model_code || modelName).trim().toUpperCase().replace(/\s+/g, '_');
    if (!brandId || !modelName || !modelCode) return res.status(400).json({ error: 'Merek, nama model, dan kode model wajib diisi.' });

    const { data, error } = await supabase
      .from('olt_models')
      .insert({
        workspace_id: wsId,
        brand_id: brandId,
        model_name: modelName,
        model_code: modelCode,
        firmware_version: String(b.firmware_version || '').trim(),
        cli_access_type: ['ssh', 'telnet', 'ssh_telnet'].includes(b.cli_access_type) ? b.cli_access_type : 'ssh',
        default_prompt: String(b.default_prompt || '#').trim(),
        description: String(b.description || '').trim(),
        status: b.status === 'inactive' ? 'inactive' : 'active',
      })
      .select()
      .single();
    if (error) {
      if (String(error.code) === '23505') return res.status(409).json({ error: `Kode model "${modelCode}" sudah terdaftar pada merek ini.` });
      throw error;
    }
    res.status(201).json({ model: data });
  })
);

router.put(
  '/models/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_brands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const id = Number(req.params.id);
    const b = req.body || {};
    const { data, error } = await supabase
      .from('olt_models')
      .update({
        brand_id: Number(b.brand_id),
        model_name: String(b.model_name || '').trim(),
        model_code: String(b.model_code || '').trim().toUpperCase().replace(/\s+/g, '_'),
        firmware_version: String(b.firmware_version || '').trim(),
        cli_access_type: ['ssh', 'telnet', 'ssh_telnet'].includes(b.cli_access_type) ? b.cli_access_type : 'ssh',
        default_prompt: String(b.default_prompt || '#').trim(),
        description: String(b.description || '').trim(),
        status: b.status === 'inactive' ? 'inactive' : 'active',
      })
      .eq('id', id)
      .eq('workspace_id', wsId)
      .select()
      .single();
    if (error) throw error;
    res.json({ model: data });
  })
);

router.delete(
  '/models/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_brands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const id = Number(req.params.id);
    const { data: usedDevs } = await supabase.from('olt_devices').select('id').eq('workspace_id', wsId).eq('model_id', id).limit(1);
    if (usedDevs && usedDevs.length > 0) {
      return res.status(409).json({ error: 'Model sedang digunakan oleh perangkat OLT dan tidak dapat dihapus.' });
    }
    const { error } = await supabase.from('olt_models').delete().eq('id', id).eq('workspace_id', wsId);
    if (error) throw error;
    res.json({ ok: true });
  })
);

router.post(
  '/firmware-profiles',
  authenticateToken,
  requirePermission('olt_cli.manage_brands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const b = req.body || {};
    if (!b.model_id || !String(b.firmware_version || '').trim()) {
      return res.status(400).json({ error: 'Model dan versi firmware wajib diisi.' });
    }
    const { data, error } = await supabase
      .from('olt_firmware_profiles')
      .insert({
        workspace_id: wsId,
        model_id: Number(b.model_id),
        firmware_version: String(b.firmware_version).trim(),
        prompt_pattern: String(b.prompt_pattern || '[>#]\\s*$').trim(),
        pagination_config: b.pagination_config || { enabled: true, promptPattern: '--More--|---- More ----', continueKey: ' ' },
        compatibility_notes: String(b.compatibility_notes || '').trim(),
      })
      .select()
      .single();
    if (error) throw error;
    res.status(201).json({ firmwareProfile: data });
  })
);

router.delete(
  '/firmware-profiles/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_brands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const { error } = await supabase.from('olt_firmware_profiles').delete().eq('id', Number(req.params.id)).eq('workspace_id', wsId);
    if (error) throw error;
    res.json({ ok: true });
  })
);

// ==================== OLT DEVICE MANAGEMENT ====================
router.post(
  '/devices',
  authenticateToken,
  requirePermission('olt_cli.manage_devices'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const b = req.body || {};
    const deviceName = String(b.device_name || '').trim();
    const managementIp = String(b.management_ip || '').trim();
    const protocol = b.connection_protocol === 'telnet' ? 'telnet' : 'ssh';
    const port = parseInt(b.connection_port || (protocol === 'telnet' ? 23 : 22), 10);

    if (!deviceName || !b.brand_id || !b.model_id || !managementIp) {
      return res.status(400).json({ error: 'Nama OLT, Merek, Model, dan IP Management wajib diisi.' });
    }

    const encrypted = cliEngine.encryptCredentials({
      username: b.username || '',
      password: b.password || '',
      enablePassword: b.enable_password || '',
    });

    const { data, error } = await supabase
      .from('olt_devices')
      .insert({
        workspace_id: wsId,
        device_name: deviceName,
        brand_id: Number(b.brand_id),
        model_id: Number(b.model_id),
        firmware_profile_id: b.firmware_profile_id ? Number(b.firmware_profile_id) : null,
        pop_id: String(b.pop_id || '').trim(),
        pop_name: String(b.pop_name || '').trim(),
        management_ip: managementIp,
        connection_protocol: protocol,
        connection_port: Number.isFinite(port) && port > 0 ? port : (protocol === 'telnet' ? 23 : 22),
        encrypted_credentials: encrypted,
        firmware: String(b.firmware || '').trim(),
        status: 'not_connected',
        description: String(b.description || '').trim(),
      })
      .select()
      .single();
    if (error) throw error;
    await writeActivityLog(req.user, 'olt_management', 'DEVICE_CREATE', deviceName, `Menambah perangkat OLT ${deviceName} (${managementIp}:${port})`);
    res.status(201).json({ device: sanitizeDevice(data, true) });
  })
);

router.put(
  '/devices/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_devices'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const id = Number(req.params.id);
    const { data: existing, error: exErr } = await supabase.from('olt_devices').select('*').eq('id', id).eq('workspace_id', wsId).maybeSingle();
    if (exErr) throw exErr;
    if (!existing) return res.status(404).json({ error: 'Perangkat OLT tidak ditemukan.' });

    const b = req.body || {};
    const protocol = b.connection_protocol === 'telnet' ? 'telnet' : 'ssh';
    const port = parseInt(b.connection_port || existing.connection_port, 10);

    let nextEnc = existing.encrypted_credentials;
    if (b.username !== undefined || (b.password && String(b.password).length > 0)) {
      let curCreds = { username: '', password: '', enablePassword: '' };
      try { curCreds = cliEngine.decryptCredentials(existing.encrypted_credentials); } catch (_) {}
      nextEnc = cliEngine.encryptCredentials({
        username: b.username !== undefined ? b.username : curCreds.username,
        password: (b.password && String(b.password).length > 0) ? b.password : curCreds.password,
        enablePassword: b.enable_password !== undefined ? b.enable_password : curCreds.enablePassword,
      });
    }

    const { data, error } = await supabase
      .from('olt_devices')
      .update({
        device_name: String(b.device_name || existing.device_name).trim(),
        brand_id: b.brand_id ? Number(b.brand_id) : existing.brand_id,
        model_id: b.model_id ? Number(b.model_id) : existing.model_id,
        firmware_profile_id: b.firmware_profile_id !== undefined ? (b.firmware_profile_id ? Number(b.firmware_profile_id) : null) : existing.firmware_profile_id,
        pop_id: b.pop_id !== undefined ? String(b.pop_id || '').trim() : existing.pop_id,
        pop_name: b.pop_name !== undefined ? String(b.pop_name || '').trim() : existing.pop_name,
        management_ip: String(b.management_ip || existing.management_ip).trim(),
        connection_protocol: protocol,
        connection_port: Number.isFinite(port) && port > 0 ? port : existing.connection_port,
        encrypted_credentials: nextEnc,
        firmware: b.firmware !== undefined ? String(b.firmware || '').trim() : existing.firmware,
        description: b.description !== undefined ? String(b.description || '').trim() : existing.description,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', wsId)
      .select()
      .single();
    if (error) throw error;
    res.json({ device: sanitizeDevice(data, true) });
  })
);

router.delete(
  '/devices/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_devices'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const id = Number(req.params.id);
    const { error } = await supabase.from('olt_devices').delete().eq('id', id).eq('workspace_id', wsId);
    if (error) throw error;
    res.json({ ok: true });
  })
);

router.post(
  '/devices/:id/test-connection',
  authenticateToken,
  requirePermission('olt_cli.terminal'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const id = Number(req.params.id);
    const { data: device } = await supabase.from('olt_devices').select('*').eq('id', id).eq('workspace_id', wsId).maybeSingle();
    if (!device) return res.status(404).json({ error: 'Perangkat OLT tidak ditemukan.' });

    let fwProfile = null;
    if (device.firmware_profile_id) {
      const { data: fw } = await supabase.from('olt_firmware_profiles').select('*').eq('id', device.firmware_profile_id).maybeSingle();
      fwProfile = fw;
    }

    try {
      const result = await cliEngine.testDeviceConnection({ device, firmwareProfile: fwProfile, timeoutMs: 12000 });
      await supabase.from('olt_devices').update({
        status: 'online',
        last_connected_at: new Date().toISOString(),
        last_error: '',
        updated_at: new Date().toISOString(),
      }).eq('id', id);
      await supabase.from('olt_connection_logs').insert({
        workspace_id: wsId,
        device_id: id,
        device_name_snapshot: device.device_name,
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        connection_status: 'connected',
        disconnected_at: new Date().toISOString(),
      });
      res.json(result);
    } catch (err) {
      await supabase.from('olt_devices').update({
        status: 'offline',
        last_error: err.message || 'Koneksi gagal',
        updated_at: new Date().toISOString(),
      }).eq('id', id);
      await supabase.from('olt_connection_logs').insert({
        workspace_id: wsId,
        device_id: id,
        device_name_snapshot: device.device_name,
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        connection_status: /timeout/i.test(err.message) ? 'timeout' : 'failed',
        error_message: err.message,
      });
      res.status(502).json({ ok: false, error: err.message });
    }
  })
);

// ==================== CLI CATEGORIES & COMMAND LIBRARY ====================
router.post(
  '/categories',
  authenticateToken,
  requirePermission('olt_cli.manage_commands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const categoryName = String(req.body?.category_name || '').trim();
    if (!categoryName) return res.status(400).json({ error: 'Nama kategori CLI wajib diisi.' });
    const { data, error } = await supabase
      .from('olt_cli_categories')
      .insert({
        workspace_id: wsId,
        category_name: categoryName,
        description: String(req.body?.description || '').trim(),
        status: 'active',
      })
      .select()
      .single();
    if (error) throw error;
    res.status(201).json({ category: data });
  })
);

router.post(
  '/commands',
  authenticateToken,
  requirePermission('olt_cli.manage_commands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const b = req.body || {};
    // PENTING: Simpan cli_command persis sebagaimana ditulis administrator, tanpa menerjemahkan/mengubah sintaks!
    const cliCommand = String(b.cli_command ?? '');
    const commandName = String(b.command_name || '').trim();
    if (!commandName || !cliCommand.trim() || !b.brand_id || !b.model_id) {
      return res.status(400).json({ error: 'Nama command, sintaks CLI, merek, dan model wajib diisi.' });
    }

    const { data, error } = await supabase
      .from('olt_cli_commands')
      .insert({
        workspace_id: wsId,
        brand_id: Number(b.brand_id),
        model_id: Number(b.model_id),
        firmware_profile_id: b.firmware_profile_id ? Number(b.firmware_profile_id) : null,
        category_id: b.category_id ? Number(b.category_id) : null,
        command_name: commandName,
        cli_command: cliCommand,
        description: String(b.description || '').trim(),
        parameter_schema: Array.isArray(b.parameter_schema) ? b.parameter_schema : [],
        required_mode: String(b.required_mode || 'privileged').trim(),
        timeout: Math.max(2000, parseInt(b.timeout || 15000, 10) || 15000),
        pagination_enabled: b.pagination_enabled !== false,
        permission_level: ['monitoring', 'operator', 'config', 'admin'].includes(b.permission_level) ? b.permission_level : 'monitoring',
        version: 1,
        status: b.status === 'inactive' ? 'inactive' : 'active',
      })
      .select()
      .single();
    if (error) throw error;
    res.status(201).json({ command: data });
  })
);

router.put(
  '/commands/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_commands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const id = Number(req.params.id);
    const b = req.body || {};
    const { data: existing } = await supabase.from('olt_cli_commands').select('*').eq('id', id).eq('workspace_id', wsId).maybeSingle();
    if (!existing) return res.status(404).json({ error: 'Command CLI tidak ditemukan.' });

    // Jika save_as_version = true, simpan versi baru tanpa menghapus versi lama
    if (b.save_as_version) {
      await supabase.from('olt_cli_commands').update({ status: 'archived', updated_at: new Date().toISOString() }).eq('id', id);
      const { data: nextVer, error: vErr } = await supabase
        .from('olt_cli_commands')
        .insert({
          workspace_id: wsId,
          brand_id: Number(b.brand_id || existing.brand_id),
          model_id: Number(b.model_id || existing.model_id),
          firmware_profile_id: b.firmware_profile_id !== undefined ? (b.firmware_profile_id ? Number(b.firmware_profile_id) : null) : existing.firmware_profile_id,
          category_id: b.category_id !== undefined ? (b.category_id ? Number(b.category_id) : null) : existing.category_id,
          command_name: String(b.command_name || existing.command_name).trim(),
          cli_command: String(b.cli_command ?? existing.cli_command),
          description: String(b.description ?? existing.description).trim(),
          parameter_schema: Array.isArray(b.parameter_schema) ? b.parameter_schema : existing.parameter_schema,
          required_mode: String(b.required_mode || existing.required_mode).trim(),
          timeout: Math.max(2000, parseInt(b.timeout || existing.timeout, 10) || 15000),
          pagination_enabled: b.pagination_enabled !== undefined ? Boolean(b.pagination_enabled) : existing.pagination_enabled,
          permission_level: ['monitoring', 'operator', 'config', 'admin'].includes(b.permission_level) ? b.permission_level : existing.permission_level,
          version: Number(existing.version || 1) + 1,
          parent_command_id: existing.parent_command_id || existing.id,
          status: 'active',
        })
        .select()
        .single();
      if (vErr) throw vErr;
      return res.json({ command: nextVer, versioned: true });
    }

    const { data, error } = await supabase
      .from('olt_cli_commands')
      .update({
        brand_id: b.brand_id ? Number(b.brand_id) : existing.brand_id,
        model_id: b.model_id ? Number(b.model_id) : existing.model_id,
        firmware_profile_id: b.firmware_profile_id !== undefined ? (b.firmware_profile_id ? Number(b.firmware_profile_id) : null) : existing.firmware_profile_id,
        category_id: b.category_id !== undefined ? (b.category_id ? Number(b.category_id) : null) : existing.category_id,
        command_name: String(b.command_name || existing.command_name).trim(),
        cli_command: b.cli_command !== undefined ? String(b.cli_command) : existing.cli_command,
        description: b.description !== undefined ? String(b.description).trim() : existing.description,
        parameter_schema: Array.isArray(b.parameter_schema) ? b.parameter_schema : existing.parameter_schema,
        required_mode: b.required_mode !== undefined ? String(b.required_mode).trim() : existing.required_mode,
        timeout: b.timeout ? Math.max(2000, parseInt(b.timeout, 10) || 15000) : existing.timeout,
        pagination_enabled: b.pagination_enabled !== undefined ? Boolean(b.pagination_enabled) : existing.pagination_enabled,
        permission_level: ['monitoring', 'operator', 'config', 'admin'].includes(b.permission_level) ? b.permission_level : existing.permission_level,
        status: ['active', 'inactive', 'archived'].includes(b.status) ? b.status : existing.status,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', wsId)
      .select()
      .single();
    if (error) throw error;
    res.json({ command: data });
  })
);

router.delete(
  '/commands/:id',
  authenticateToken,
  requirePermission('olt_cli.manage_commands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const { error } = await supabase.from('olt_cli_commands').delete().eq('id', Number(req.params.id)).eq('workspace_id', wsId);
    if (error) throw error;
    res.json({ ok: true });
  })
);

// ==================== LIVE CLI TERMINAL & EXECUTION ENGINE ====================
router.post(
  '/sessions/connect',
  authenticateToken,
  requirePermission('olt_cli.terminal'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const deviceId = Number(req.body?.device_id);
    if (!deviceId) return res.status(400).json({ error: 'Pilih perangkat OLT terlebih dahulu.' });

    const { data: device } = await supabase.from('olt_devices').select('*').eq('id', deviceId).eq('workspace_id', wsId).maybeSingle();
    if (!device) return res.status(404).json({ error: 'Perangkat OLT tidak ditemukan.' });

    let fwProfile = null;
    if (device.firmware_profile_id) {
      const { data: fw } = await supabase.from('olt_firmware_profiles').select('*').eq('id', device.firmware_profile_id).maybeSingle();
      fwProfile = fw;
    }

    try {
      const sessionInfo = await cliEngine.openSession({
        device,
        firmwareProfile: fwProfile,
        userId: req.user.id,
        timeoutMs: 15000,
      });

      await supabase.from('olt_devices').update({
        status: 'online',
        last_connected_at: new Date().toISOString(),
        last_error: '',
        updated_at: new Date().toISOString(),
      }).eq('id', deviceId);

      const { data: connLog } = await supabase.from('olt_connection_logs').insert({
        workspace_id: wsId,
        device_id: deviceId,
        device_name_snapshot: device.device_name,
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        connection_status: 'connected',
      }).select('id').single();

      res.json({
        ...sessionInfo,
        deviceName: device.device_name,
        managementIp: device.management_ip,
        connectionLogId: connLog?.id || null,
      });
    } catch (err) {
      await supabase.from('olt_devices').update({
        status: 'offline',
        last_error: err.message || 'Gagal terhubung',
        updated_at: new Date().toISOString(),
      }).eq('id', deviceId);

      await supabase.from('olt_connection_logs').insert({
        workspace_id: wsId,
        device_id: deviceId,
        device_name_snapshot: device.device_name,
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        connection_status: /timeout/i.test(err.message) ? 'timeout' : 'failed',
        error_message: err.message,
      });
      res.status(502).json({ error: err.message });
    }
  })
);

router.post(
  '/sessions/:sessionId/execute',
  authenticateToken,
  requirePermission('olt_cli.execute'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const isSuper = normalizeRole(req.user.role) === 'superadmin';
    const session = cliEngine.getSession(req.params.sessionId, req.user.id, isSuper);
    if (!session) {
      return res.status(404).json({ error: 'Sesi terminal tidak ditemukan atau sudah berakhir. Silakan Connect ulang.' });
    }

    const b = req.body || {};
    let cmdToRun = String(b.command ?? '');
    let cmdRecord = null;
    let timeoutMs = Math.max(2000, parseInt(b.timeout || 15000, 10) || 15000);
    let paginationEnabled = b.pagination_enabled !== false;

    if (b.command_id) {
      const { data: rec } = await supabase.from('olt_cli_commands').select('*').eq('id', Number(b.command_id)).eq('workspace_id', wsId).maybeSingle();
      if (!rec) return res.status(404).json({ error: 'Command library tidak ditemukan.' });
      cmdRecord = rec;
      timeoutMs = rec.timeout || timeoutMs;
      paginationEnabled = rec.pagination_enabled !== false;
      cmdToRun = cliEngine.resolveCommandTemplate(rec.cli_command, rec.parameter_schema, b.params || {});
    }

    if (!cmdToRun.trim()) return res.status(400).json({ error: 'Perintah CLI kosong.' });

    const needsConfigPerm = (cmdRecord && (cmdRecord.permission_level === 'config' || cmdRecord.permission_level === 'admin')) || cliEngine.isRiskyCommand(cmdToRun);
    if (needsConfigPerm && !hasPermission(req.user, 'olt_cli.config')) {
      await supabase.from('olt_cli_execution_logs').insert({
        workspace_id: wsId,
        device_id: session.deviceId,
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        command_id: cmdRecord?.id || null,
        executed_command: cmdToRun,
        execution_status: 'blocked',
        error_message: 'Izin olt_cli.config diperlukan untuk perintah konfigurasi/berisiko.',
      });
      return res.status(403).json({ error: 'Akses ditolak: Anda tidak memiliki izin menjalankan perintah konfigurasi/berisiko (olt_cli.config).' });
    }

    const { data: dev } = await supabase.from('olt_devices').select('device_name').eq('id', session.deviceId).maybeSingle();

    try {
      const result = await session.execute(cmdToRun, timeoutMs, paginationEnabled);
      await supabase.from('olt_cli_execution_logs').insert({
        workspace_id: wsId,
        device_id: session.deviceId,
        device_name_snapshot: dev?.device_name || '',
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        command_id: cmdRecord?.id || null,
        executed_command: cmdToRun,
        execution_status: 'success',
        output: result.output,
        execution_duration: result.durationMs,
      });
      res.json({
        executed_command: cmdToRun,
        output: result.output,
        prompt: result.prompt,
        durationMs: result.durationMs,
        executedAt: new Date().toISOString(),
      });
    } catch (err) {
      await supabase.from('olt_cli_execution_logs').insert({
        workspace_id: wsId,
        device_id: session.deviceId,
        device_name_snapshot: dev?.device_name || '',
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        command_id: cmdRecord?.id || null,
        executed_command: cmdToRun,
        execution_status: /timeout/i.test(err.message) ? 'timeout' : 'error',
        error_message: err.message,
      });
      res.status(502).json({ error: err.message });
    }
  })
);

router.post(
  '/sessions/:sessionId/disconnect',
  authenticateToken,
  requirePermission('olt_cli.terminal'),
  asyncHandler(async (req, res) => {
    const closed = cliEngine.closeSession(req.params.sessionId);
    if (req.body?.connectionLogId) {
      await supabase.from('olt_connection_logs').update({
        connection_status: 'disconnected',
        disconnected_at: new Date().toISOString(),
      }).eq('id', Number(req.body.connectionLogId));
    }
    res.json({ ok: true, closed });
  })
);

// ==================== CLI COMMAND TESTER ====================
router.post(
  '/tester/run',
  authenticateToken,
  requirePermission('olt_cli.manage_commands'),
  asyncHandler(async (req, res) => {
    const wsId = req.user.workspace_id || 1;
    const b = req.body || {};
    const deviceId = Number(b.device_id);
    if (!deviceId) return res.status(400).json({ error: 'Pilih perangkat OLT untuk pengujian.' });

    const cmdToRun = cliEngine.resolveCommandTemplate(b.cli_command, b.parameter_schema || [], b.params || {});
    const { data: device } = await supabase.from('olt_devices').select('*').eq('id', deviceId).eq('workspace_id', wsId).maybeSingle();
    if (!device) return res.status(404).json({ error: 'Perangkat OLT tidak ditemukan.' });

    let fwProfile = null;
    if (device.firmware_profile_id) {
      const { data: fw } = await supabase.from('olt_firmware_profiles').select('*').eq('id', device.firmware_profile_id).maybeSingle();
      fwProfile = fw;
    }

    let opened = null;
    try {
      opened = await cliEngine.openSession({ device, firmwareProfile: fwProfile, userId: `tester_${req.user.id}`, timeoutMs: 12000 });
      const sess = cliEngine.getSession(opened.sessionId, `tester_${req.user.id}`, true);
      const result = await sess.execute(cmdToRun, Number(b.timeout || 15000), b.pagination_enabled !== false);
      cliEngine.closeSession(opened.sessionId);

      await supabase.from('olt_cli_execution_logs').insert({
        workspace_id: wsId,
        device_id: deviceId,
        device_name_snapshot: device.device_name,
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        executed_command: cmdToRun,
        execution_status: 'success',
        output: result.output,
        execution_duration: result.durationMs,
      });

      res.json({
        ok: true,
        deviceName: device.device_name,
        executed_command: cmdToRun,
        output: result.output,
        prompt: result.prompt,
        durationMs: result.durationMs,
        testedAt: new Date().toISOString(),
      });
    } catch (err) {
      if (opened?.sessionId) cliEngine.closeSession(opened.sessionId);
      await supabase.from('olt_cli_execution_logs').insert({
        workspace_id: wsId,
        device_id: deviceId,
        device_name_snapshot: device.device_name,
        user_id: req.user.id || null,
        user_name_snapshot: req.user.full_name || req.user.username,
        executed_command: cmdToRun,
        execution_status: 'error',
        error_message: err.message,
      });
      res.status(502).json({ ok: false, error: err.message });
    }
  })
);

module.exports = router;
