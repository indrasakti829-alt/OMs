/**
 * OMS Core Settings & Centralized User/Role Permission Controller.
 */
(function (global) {
  'use strict';

  const OMS = (global.OMS = global.OMS || {});

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatPermissionGroups(allPermissions) {
    const groups = [
      { key: 'dashboard', title: 'Dashboard', match: (p) => p.startsWith('dashboard.') },
      { key: 'inventory', title: 'Inventory & Pelanggan', match: (p) => p.startsWith('inventory.') || p.startsWith('customers_folder.') },
      { key: 'maps', title: 'ISP Maps & GIS', match: (p) => p.startsWith('maps.') },
      { key: 'olt_pop', title: 'OLT & POP Inventory', match: (p) => p.startsWith('olt.') || p.startsWith('pop.') },
      { key: 'system', title: 'Management & Sistem', match: (p) => ['users.', 'roles.', 'logs.', 'backup.', 'settings.'].some((x) => p.startsWith(x)) },
    ];
    return groups.map((g) => ({
      ...g,
      perms: (allPermissions || []).filter(g.match),
    }));
  }

  // ==================== SETTINGS (PROFIL + IMPORT BACKUP MAPS) ====================
  function initSettings() {
    const pwdForm = document.getElementById('change-own-password-form');
    if (pwdForm) {
      pwdForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const cur = document.getElementById('own-cur-pass')?.value || '';
        const next = document.getElementById('own-new-pass')?.value || '';
        try {
          const res = await OMS.api.apiFetch('/api/auth/change-password', {
            method: 'POST',
            body: JSON.stringify({ currentPassword: cur, newPassword: next }),
          });
          if (typeof global.showToast === 'function') global.showToast(res.message || 'Password diperbarui');
          pwdForm.reset();
        } catch (err) {
          if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
        }
      });
    }

    document.getElementById('btn-export-unified-json')?.addEventListener('click', async () => {
      try {
        const data = await OMS.api.apiFetch('/api/backup/full-export');
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `oms_unified_backup_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        if (typeof global.showToast === 'function') global.showToast('Backup JSON terpadu berhasil diunduh!');
      } catch (err) {
        if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
      }
    });

    document.getElementById('btn-import-maps-backup-json')?.addEventListener('click', async () => {
      const fileInput = document.getElementById('import-maps-backup-file');
      const mode = document.getElementById('import-maps-backup-mode')?.value || 'merge';
      const file = fileInput?.files?.[0];
      if (!file) {
        if (typeof global.showToast === 'function') global.showToast('Pilih file JSON backup ISP Maps terlebih dahulu.', 'error');
        return;
      }
      try {
        const raw = await file.text();
        const backup = JSON.parse(raw);
        const res = await OMS.api.apiFetch('/api/maps/import-backup', {
          method: 'POST',
          body: JSON.stringify({ mode, backup }),
        });
        if (typeof global.showToast === 'function') {
          global.showToast(`Import backup Maps (${mode}) berhasil! (${res.stats?.customers?.total || 0} pelanggan, ${res.stats?.odps?.total || 0} ODP)`);
        }
        fileInput.value = '';
        if (global.BNMModule?.reloadFromServer) await global.BNMModule.reloadFromServer();
      } catch (err) {
        if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
      }
    });
  }

  function refreshSettings() {
    const u = OMS.auth.getUser();
    if (!u) return;
    const nameEl = document.getElementById('profile-fullname-display');
    const roleEl = document.getElementById('profile-role-display');
    if (nameEl) nameEl.textContent = `${u.full_name || u.username} (@${u.username})`;
    if (roleEl) {
      const areasLabel = Array.isArray(u.areas) && !u.areas.includes('ALL') ? u.areas.join(', ') : 'Semua Wilayah';
      roleEl.textContent = `${OMS.auth.getRoleLabel(u.role)} • Area: ${areasLabel}`;
    }
  }

  // ==================== USER & ROLE MATRIX MANAGER ====================
  const userState = {
    roles: [],
    allPermissions: [],
    users: [],
  };

  function renderPermMatrixCheckboxes(containerId, checkboxClass, selectedPerms = []) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const selSet = new Set(selectedPerms || []);
    const groups = formatPermissionGroups(userState.allPermissions);
    el.innerHTML = groups
      .map(
        (g) => `
        <div class="perm-group-card">
          <div class="perm-group-title">${esc(g.title)}</div>
          ${g.perms
            .map(
              (p) => `
            <label class="perm-check-item">
              <input type="checkbox" class="${checkboxClass}" value="${esc(p)}" ${selSet.has(p) ? 'checked' : ''} />
              <span>${esc(p)}</span>
            </label>`
            )
            .join('')}
        </div>`
      )
      .join('');
  }

  function renderUsersTable() {
    const tbody = document.getElementById('users-tbody');
    if (!tbody) return;
    const currentU = OMS.auth.getUser();
    if (!userState.users.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">Belum ada data pengguna.</td></tr>';
      return;
    }
    tbody.innerHTML = userState.users
      .map((u) => {
        const isSelf = currentU && Number(u.id) === Number(currentU.id);
        const areaTxt = Array.isArray(u.areas) ? u.areas.join(', ') : 'ALL';
        const statusBadge = u.is_active !== false
          ? '<span class="badge badge-in">Aktif</span>'
          : '<span class="badge badge-out">Nonaktif</span>';
        const permNote = Array.isArray(u.permissions) && u.permissions.length > 0
          ? `<div class="text-sm text-muted">Custom (${u.permissions.length} izin)</div>`
          : '';
        return `
          <tr>
            <td><strong>${esc(u.username)}</strong></td>
            <td>${esc(u.full_name || u.username)}${u.custom_role_name ? `<div class="text-sm text-muted">${esc(u.custom_role_name)}</div>` : ''}</td>
            <td><span class="badge badge-info">${esc(OMS.auth.getRoleLabel(u.role))}</span>${permNote}</td>
            <td class="text-sm">${esc(areaTxt)}</td>
            <td>${statusBadge}</td>
            <td>
              <div class="btn-group">
                <button type="button" class="btn-icon-edit" onclick="OMS.users.editUser(${u.id})">Edit</button>
                <button type="button" class="btn-icon-edit" onclick="OMS.users.resetPassword(${u.id}, '${esc(u.username)}')">Reset PW</button>
                ${isSelf ? '' : `<button type="button" class="btn-icon-danger" onclick="OMS.users.deleteUser(${u.id}, '${esc(u.username)}')">Hapus</button>`}
              </div>
            </td>
          </tr>`;
      })
      .join('');
  }

  function renderRoleMatrixEditor() {
    const sel = document.getElementById('role-matrix-select');
    if (!sel || userState.roles.length === 0) return;
    const prev = sel.value || 'teknisi';
    sel.innerHTML = userState.roles
      .map((r) => `<option value="${esc(r.code)}">${esc(r.name)} (${esc(r.code)})</option>`)
      .join('');
    if (userState.roles.some((r) => r.code === prev)) sel.value = prev;

    const activeRole = userState.roles.find((r) => r.code === sel.value) || userState.roles[0];
    const descEl = document.getElementById('role-matrix-desc');
    if (descEl) descEl.textContent = activeRole.description || '';
    renderPermMatrixCheckboxes('role-matrix-grid', 'role-matrix-cb', activeRole.default_permissions || []);

    const isSuper = activeRole.code === 'superadmin';
    document.querySelectorAll('.role-matrix-cb').forEach((cb) => {
      cb.disabled = isSuper;
    });
    const saveBtn = document.getElementById('btn-save-role-matrix');
    if (saveBtn) saveBtn.disabled = isSuper;
  }

  function resetUserForm() {
    document.getElementById('user-form')?.reset();
    const editId = document.getElementById('edit-user-id');
    if (editId) editId.value = '';
    const un = document.getElementById('new-username');
    if (un) un.disabled = false;
    const areas = document.getElementById('new-user-areas');
    if (areas) areas.value = 'ALL';
    document.getElementById('btn-reset-user-form')?.classList.add('hidden');
    const roleSel = document.getElementById('new-role');
    const defRole = userState.roles.find((r) => r.code === (roleSel?.value || 'teknisi'));
    renderPermMatrixCheckboxes('user-perm-matrix-box', 'user-perm-cb', defRole?.default_permissions || []);
  }

  async function refreshUsers() {
    if (!OMS.auth.hasPermission('users.manage')) return;
    try {
      const [rolesRes, usersRes] = await Promise.all([
        OMS.api.apiFetch('/api/roles'),
        OMS.api.apiFetch('/api/users'),
      ]);
      userState.roles = rolesRes.roles || [];
      userState.allPermissions = rolesRes.allPermissions || [];
      userState.users = usersRes.users || [];

      renderUsersTable();
      renderRoleMatrixEditor();
      if (!document.getElementById('edit-user-id')?.value) {
        const curRole = document.getElementById('new-role')?.value || 'teknisi';
        const rDef = userState.roles.find((r) => r.code === curRole);
        renderPermMatrixCheckboxes('user-perm-matrix-box', 'user-perm-cb', rDef?.default_permissions || []);
      }
    } catch (err) {
      if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
    }
  }

  async function refreshDeleteRequests() {
    if (!OMS.auth.hasPermission('logs.view')) return;
    try {
      const data = await OMS.api.apiFetch('/api/delete-requests');
      const list = data.requests || [];
      const pending = Number(data.pending_count || 0);
      const badge = document.getElementById('pending-del-count-badge');
      const sideBadge = document.getElementById('sidebar-pending-del-badge');
      if (badge) badge.textContent = String(pending);
      if (sideBadge) {
        sideBadge.textContent = String(pending);
        sideBadge.classList.toggle('hidden', pending === 0);
      }

      const tbody = document.getElementById('delete-requests-tbody');
      if (!tbody) return;
      if (list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">Tidak ada permintaan hapus data.</td></tr>';
        return;
      }
      const isSuper = OMS.auth.isSuperadmin();
      tbody.innerHTML = list
        .map((r) => {
          const stCls = r.status === 'APPROVED' ? 'badge-in' : r.status === 'PENDING' ? 'badge-warning' : 'badge-out';
          const actions =
            r.status === 'PENDING' && isSuper
              ? `<button type="button" class="btn-icon-edit" onclick="OMS.users.approveDeleteReq(${r.id})">Setujui</button>
                 <button type="button" class="btn-icon-danger" onclick="OMS.users.rejectDeleteReq(${r.id})">Tolak</button>`
              : `<span class="text-sm text-muted">${esc(r.resolved_by || '-')}</span>`;
          return `
            <tr>
              <td class="text-sm">${esc(String(r.created_at || '').slice(0, 16).replace('T', ' '))}</td>
              <td><strong>${esc(r.full_name || r.username)}</strong></td>
              <td>${esc(r.role)}</td>
              <td><code>${esc(r.entity)}</code> — ${esc(r.label)}</td>
              <td><span class="badge ${stCls}">${esc(r.status)}</span></td>
              <td>${actions}</td>
            </tr>`;
        })
        .join('');
    } catch {
      // ignore non-fatal
    }
  }

  function initUsers() {
    document.getElementById('tab-users-accounts')?.addEventListener('click', () => {
      document.getElementById('tab-users-accounts')?.classList.add('active');
      document.getElementById('tab-users-roles')?.classList.remove('active');
      document.getElementById('users-accounts-pane')?.classList.remove('hidden');
      document.getElementById('users-roles-pane')?.classList.add('hidden');
    });

    document.getElementById('tab-users-roles')?.addEventListener('click', () => {
      document.getElementById('tab-users-roles')?.classList.add('active');
      document.getElementById('tab-users-accounts')?.classList.remove('active');
      document.getElementById('users-roles-pane')?.classList.remove('hidden');
      document.getElementById('users-accounts-pane')?.classList.add('hidden');
      renderRoleMatrixEditor();
    });

    document.getElementById('role-matrix-select')?.addEventListener('change', renderRoleMatrixEditor);

    document.getElementById('btn-save-role-matrix')?.addEventListener('click', async () => {
      const code = document.getElementById('role-matrix-select')?.value;
      if (!code) return;
      const checked = Array.from(document.querySelectorAll('.role-matrix-cb:checked')).map((cb) => cb.value);
      try {
        await OMS.api.apiFetch(`/api/roles/${encodeURIComponent(code)}`, {
          method: 'PUT',
          body: JSON.stringify({ default_permissions: checked }),
        });
        if (typeof global.showToast === 'function') global.showToast(`Default permission role ${code} disimpan!`);
        await refreshUsers();
      } catch (err) {
        if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
      }
    });

    document.getElementById('new-role')?.addEventListener('change', (e) => {
      if (document.getElementById('edit-user-id')?.value) return;
      const rDef = userState.roles.find((r) => r.code === e.target.value);
      renderPermMatrixCheckboxes('user-perm-matrix-box', 'user-perm-cb', rDef?.default_permissions || []);
    });

    document.getElementById('btn-load-role-defaults')?.addEventListener('click', () => {
      const rCode = document.getElementById('new-role')?.value || 'teknisi';
      const rDef = userState.roles.find((r) => r.code === rCode);
      renderPermMatrixCheckboxes('user-perm-matrix-box', 'user-perm-cb', rDef?.default_permissions || []);
    });

    document.getElementById('btn-reset-user-form')?.addEventListener('click', resetUserForm);
    document.getElementById('btn-refresh-users')?.addEventListener('click', refreshUsers);
    document.getElementById('btn-refresh-delete-requests')?.addEventListener('click', refreshDeleteRequests);

    document.getElementById('user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = document.getElementById('edit-user-id')?.value;
      const role = document.getElementById('new-role')?.value || 'teknisi';
      const selectedPerms = Array.from(document.querySelectorAll('.user-perm-cb:checked')).map((cb) => cb.value);
      const roleDef = userState.roles.find((r) => r.code === role);
      const defSet = new Set(roleDef?.default_permissions || []);
      const isIdenticalToDefault =
        selectedPerms.length === defSet.size && selectedPerms.every((p) => defSet.has(p));

      const rawAreas = (document.getElementById('new-user-areas')?.value || 'ALL')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const payload = {
        username: document.getElementById('new-username')?.value.trim(),
        full_name: document.getElementById('new-fullname')?.value.trim(),
        email: document.getElementById('new-email')?.value.trim(),
        role,
        custom_role_name: document.getElementById('new-custom-role-name')?.value.trim(),
        areas: rawAreas.length > 0 ? rawAreas : ['ALL'],
        is_active: Boolean(document.getElementById('new-user-active')?.checked),
        permissions: isIdenticalToDefault ? [] : selectedPerms,
      };
      const pw = document.getElementById('new-password')?.value || '';
      if (pw) payload.password = pw;

      try {
        if (editId) {
          await OMS.api.apiFetch(`/api/users/${editId}`, { method: 'PUT', body: JSON.stringify(payload) });
          if (pw) {
            await OMS.api.apiFetch(`/api/users/${editId}/password`, { method: 'PUT', body: JSON.stringify({ password: pw }) });
          }
          if (typeof global.showToast === 'function') global.showToast('Data pengguna diperbarui!');
        } else {
          await OMS.api.apiFetch('/api/users', { method: 'POST', body: JSON.stringify(payload) });
          if (typeof global.showToast === 'function') global.showToast('Pengguna baru berhasil ditambahkan!');
        }
        resetUserForm();
        await refreshUsers();
      } catch (err) {
        if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
      }
    });
  }

  OMS.settings = {
    init: initSettings,
    refresh: refreshSettings,
  };

  OMS.users = {
    init: initUsers,
    refresh: refreshUsers,
    refreshDeleteRequests,
    editUser(id) {
      const u = userState.users.find((x) => Number(x.id) === Number(id));
      if (!u) return;
      document.getElementById('edit-user-id').value = String(u.id);
      const un = document.getElementById('new-username');
      if (un) {
        un.value = u.username;
        un.disabled = true;
      }
      document.getElementById('new-fullname').value = u.full_name || '';
      document.getElementById('new-email').value = u.email || '';
      document.getElementById('new-password').value = '';
      document.getElementById('new-role').value = u.role || 'teknisi';
      document.getElementById('new-custom-role-name').value = u.custom_role_name || '';
      document.getElementById('new-user-areas').value = Array.isArray(u.areas) ? u.areas.join(', ') : 'ALL';
      document.getElementById('new-user-active').checked = u.is_active !== false;
      renderPermMatrixCheckboxes('user-perm-matrix-box', 'user-perm-cb', u.effective_permissions || []);
      document.getElementById('btn-reset-user-form')?.classList.remove('hidden');
      document.getElementById('user-form')?.scrollIntoView({ behavior: 'smooth' });
    },
    async resetPassword(id, username) {
      const nextPw = prompt(`Masukkan password baru untuk ${username} (minimal 4 karakter):`);
      if (!nextPw) return;
      try {
        await OMS.api.apiFetch(`/api/users/${id}/password`, {
          method: 'PUT',
          body: JSON.stringify({ password: nextPw }),
        });
        if (typeof global.showToast === 'function') global.showToast(`Password ${username} berhasil direset.`);
      } catch (err) {
        if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
      }
    },
    async deleteUser(id, username) {
      if (!confirm(`Yakin ingin menghapus akun "${username}"?`)) return;
      try {
        await OMS.api.apiFetch(`/api/users/${id}`, { method: 'DELETE' });
        if (typeof global.showToast === 'function') global.showToast(`Akun ${username} dihapus.`);
        await refreshUsers();
      } catch (err) {
        if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
      }
    },
    async approveDeleteReq(id) {
      if (!confirm('Setujui & eksekusi penghapusan data ini?')) return;
      try {
        await OMS.api.apiFetch(`/api/delete-requests/${id}/approve`, { method: 'POST' });
        if (typeof global.showToast === 'function') global.showToast('Permintaan hapus disetujui.');
        await refreshDeleteRequests();
      } catch (err) {
        if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
      }
    },
    async rejectDeleteReq(id) {
      if (!confirm('Tolak permintaan hapus data ini?')) return;
      try {
        await OMS.api.apiFetch(`/api/delete-requests/${id}/reject`, { method: 'POST' });
        if (typeof global.showToast === 'function') global.showToast('Permintaan hapus ditolak.');
        await refreshDeleteRequests();
      } catch (err) {
        if (typeof global.showToast === 'function') global.showToast(err.message, 'error');
      }
    },
  };
})(window);
