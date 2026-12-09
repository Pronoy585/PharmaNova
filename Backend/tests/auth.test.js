const { setup, teardown, api, loginAs, auth, M, ROLE_NAMES } = require('./helpers');

beforeAll(setup);
afterAll(teardown);

describe('Authentication', () => {
  const creds = { name: 'First User', email: 'first@example.com', password: 'Strong1Pass' };

  test('health endpoint reports database connected', async () => {
    const res = await api().get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.data.database).toBe('connected');
  });

  test('first registered user becomes Super Admin, password is hashed in MongoDB', async () => {
    const res = await api().post('/api/auth/register').send(creds);
    expect(res.status).toBe(201);
    expect(res.body.data.user.role.name).toBe(ROLE_NAMES.SUPER_ADMIN);
    expect(res.body.data.user.password).toBeUndefined();
    expect(res.headers['set-cookie'].join(';')).toMatch(/pms_token=.*HttpOnly/i);
    const stored = await M.User.findOne({ email: creds.email }).select('+password');
    expect(stored.password).not.toBe(creds.password);
    expect(stored.password).toMatch(/^\$2[aby]\$/);
  });

  test('later registrations get the least privileged role (no privilege escalation)', async () => {
    const res = await api().post('/api/auth/register').send({ name: 'Second', email: 'second@example.com', password: 'Strong1Pass', roleId: 'x', role: 'Super Admin' });
    expect(res.status).toBe(201);
    expect(res.body.data.user.role.name).toBe(ROLE_NAMES.CASHIER);
  });

  test('duplicate email is rejected (case-insensitive)', async () => {
    const res = await api().post('/api/auth/register').send({ ...creds, email: 'FIRST@example.com' });
    expect(res.status).toBe(409);
  });

  test('weak password and invalid email are rejected with field errors', async () => {
    const res = await api().post('/api/auth/register').send({ name: 'X', email: 'nope', password: 'short' });
    expect(res.status).toBe(422);
    const fields = res.body.errors.map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining(['name', 'email', 'password']));
  });

  test('login works with correct credentials and fails with wrong ones', async () => {
    const good = await api().post('/api/auth/login').send({ email: creds.email, password: creds.password });
    expect(good.status).toBe(200);
    expect(good.body.data.token).toBeTruthy();
    const uppercaseEmail = await api().post('/api/auth/login').send({ email: creds.email.toUpperCase(), password: creds.password });
    expect(uppercaseEmail.status).toBe(200);
    expect(uppercaseEmail.body.data.user.role.name).toBe(ROLE_NAMES.SUPER_ADMIN);
    const bad = await api().post('/api/auth/login').send({ email: creds.email, password: 'Wrong1Pass' });
    expect(bad.status).toBe(401);
    const unknown = await api().post('/api/auth/login').send({ email: 'ghost@example.com', password: 'Wrong1Pass' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.message).toBe(bad.body.message); // no user enumeration
  });

  test('NoSQL operator injection in login is blocked', async () => {
    const res = await api().post('/api/auth/login').send({ email: { $gt: '' }, password: { $gt: '' } });
    expect([400, 422]).toContain(res.status);
  });

  test('protected routes require a valid token', async () => {
    expect((await api().get('/api/auth/me')).status).toBe(401);
    expect((await api().get('/api/auth/me').set(auth('garbage'))).status).toBe(401);
    const { token } = await loginAs(ROLE_NAMES.ADMIN);
    const me = await api().get('/api/auth/me').set(auth(token));
    expect(me.status).toBe(200);
    expect(me.body.data.user.role.name).toBe(ROLE_NAMES.ADMIN);
  });

  test('deactivated users cannot log in or use an existing token', async () => {
    const { user, token } = await loginAs(ROLE_NAMES.PHARMACIST, 'deactivate-me@test.com');
    await M.User.updateOne({ _id: user._id }, { isActive: false });
    expect((await api().get('/api/auth/me').set(auth(token))).status).toBe(403);
    const res = await api().post('/api/auth/login').send({ email: user.email, password: 'Passw0rd!x' });
    expect(res.status).toBe(403);
  });

  test('password change invalidates old tokens and the new password works', async () => {
    const { user, token } = await loginAs(ROLE_NAMES.INVENTORY_MANAGER);
    const bad = await api().patch('/api/auth/change-password').set(auth(token)).send({ currentPassword: 'nope', newPassword: 'NewPassw0rd1' });
    expect(bad.status).toBe(422);
    const ok = await api().patch('/api/auth/change-password').set(auth(token)).send({ currentPassword: 'Passw0rd!x', newPassword: 'NewPassw0rd1' });
    expect(ok.status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(token))).status).toBe(401); // immediately, no timing window
    expect((await api().get('/api/auth/me').set(auth(ok.body.data.token))).status).toBe(200); // the fresh token works
    const login = await api().post('/api/auth/login').send({ email: user.email, password: 'NewPassw0rd1' });
    expect(login.status).toBe(200);
  });

  test('forgot / reset password flow works end to end and token is single-use', async () => {
    const generic = await api().post('/api/auth/forgot-password').send({ email: 'nobody@example.com' });
    expect(generic.status).toBe(200);
    expect(generic.body.data.devResetLink).toBeUndefined(); // does not reveal whether the account exists

    const res = await api().post('/api/auth/forgot-password').send({ email: creds.email });
    expect(res.status).toBe(200);
    const link = res.body.data.devResetLink;
    expect(link).toMatch(/reset-password\?token=/);
    const token = link.split('token=')[1];

    expect((await api().post('/api/auth/reset-password').send({ token, password: 'weak' })).status).toBe(422);
    expect((await api().post('/api/auth/reset-password').send({ token, password: 'Reset1Passw0rd' })).status).toBe(200);
    expect((await api().post('/api/auth/reset-password').send({ token, password: 'Another1Passw0rd' })).status).toBe(400);
    expect((await api().post('/api/auth/login').send({ email: creds.email, password: 'Reset1Passw0rd' })).status).toBe(200);
  });

  test('logout clears the cookie and writes an audit record', async () => {
    const { token } = await loginAs(ROLE_NAMES.ADMIN);
    const res = await api().post('/api/auth/logout').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie'].join(';')).toMatch(/pms_token=;/);
    expect(await M.ActivityLog.countDocuments({ action: 'logout' })).toBeGreaterThan(0);
  });
});

describe('Role based access control (enforced by the API)', () => {
  test('cashier cannot manage users, settings, purchases or reports', async () => {
    const { token } = await loginAs(ROLE_NAMES.CASHIER);
    for (const [method, url] of [
      ['get', '/api/users'], ['post', '/api/users'], ['get', '/api/settings'], ['get', '/api/purchases'],
      ['get', '/api/reports/profit-loss'], ['post', '/api/inventory/stock-in'], ['get', '/api/suppliers'], ['get', '/api/expenses'],
    ]) {
      const res = await api()[method](url).set(auth(token)).send({});
      expect(res.status).toBe(403);
    }
    expect((await api().get('/api/medicines').set(auth(token))).status).toBe(200);
    expect((await api().get('/api/settings/public').set(auth(token))).status).toBe(200);
  });

  test('pharmacist cannot delete medicines or manage users', async () => {
    const { token } = await loginAs(ROLE_NAMES.PHARMACIST);
    expect((await api().delete('/api/medicines/507f1f77bcf86cd799439011').set(auth(token))).status).toBe(403);
    expect((await api().get('/api/users').set(auth(token))).status).toBe(403);
  });

  test('admin can create users but cannot create a Super Admin or edit roles', async () => {
    const { token } = await loginAs(ROLE_NAMES.ADMIN);
    const roles = await M.Role.find();
    const cashierRole = roles.find((r) => r.name === ROLE_NAMES.CASHIER);
    const superRole = roles.find((r) => r.name === ROLE_NAMES.SUPER_ADMIN);
    const ok = await api().post('/api/users').set(auth(token)).send({ name: 'New Cashier', email: 'nc@example.com', password: 'Passw0rd!x', roleId: String(cashierRole._id) });
    expect(ok.status).toBe(201);
    const esc = await api().post('/api/users').set(auth(token)).send({ name: 'Evil', email: 'evil@example.com', password: 'Passw0rd!x', roleId: String(superRole._id) });
    expect(esc.status).toBe(403);
    const edit = await api().put(`/api/users/roles/${cashierRole._id}`).set(auth(token)).send({ permissions: ['*'] });
    expect(edit.status).toBe(403);
  });

  test('super admin can adjust role permissions and the change takes effect immediately', async () => {
    const { token: sa } = await loginAs(ROLE_NAMES.SUPER_ADMIN, 'sa@example.com');
    const cashierRole = await M.Role.findOne({ name: ROLE_NAMES.CASHIER });
    const { token: cashier } = await loginAs(ROLE_NAMES.CASHIER);
    expect((await api().get('/api/suppliers').set(auth(cashier))).status).toBe(403);
    const upd = await api().put(`/api/users/roles/${cashierRole._id}`).set(auth(sa)).send({ permissions: [...cashierRole.permissions, 'suppliers:read'] });
    expect(upd.status).toBe(200);
    expect((await api().get('/api/suppliers').set(auth(cashier))).status).toBe(200);
    const bad = await api().put(`/api/users/roles/${cashierRole._id}`).set(auth(sa)).send({ permissions: ['made:up'] });
    expect(bad.status).toBe(422);
  });

  test('the last active Super Admin cannot be deactivated or deleted', async () => {
    const supers = await M.User.find({ role: (await M.Role.findOne({ name: ROLE_NAMES.SUPER_ADMIN }))._id });
    const { token } = await loginAs(ROLE_NAMES.SUPER_ADMIN, 'sa@example.com');
    // deactivate all others directly so exactly one remains
    await M.User.updateMany({ _id: { $in: supers.filter((u) => u.email !== 'sa@example.com').map((u) => u._id) } }, { isActive: false });
    const self = await M.User.findOne({ email: 'sa@example.com' });
    const res = await api().delete(`/api/users/${self._id}`).set(auth(token));
    expect(res.status).toBe(422);
  });
});
