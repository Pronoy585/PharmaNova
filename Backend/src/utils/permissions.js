/**
 * Permission catalogue and default role → permission mapping.
 * Permissions are `resource:action` strings. '*' means everything.
 */
const PERMISSIONS = {
  dashboard: ['read'],
  medicines: ['read', 'write', 'delete', 'import', 'export'],
  categories: ['read', 'write', 'delete'],
  inventory: ['read', 'write'],
  batches: ['read', 'write'],
  customers: ['read', 'write', 'delete'],
  suppliers: ['read', 'write', 'delete'],
  purchases: ['read', 'write', 'receive', 'cancel'],
  sales: ['read', 'read_all', 'create', 'refund', 'unlimited_discount'],
  orders: ['read', 'write'],
  payments: ['read', 'write'],
  expenses: ['read', 'write', 'delete'],
  reports: ['read'],
  notifications: ['read'],
  users: ['read', 'write', 'delete'],
  roles: ['read', 'manage'],
  settings: ['read', 'write'],
  activity: ['read'],
};

const ALL_PERMISSIONS = Object.entries(PERMISSIONS).flatMap(([res, acts]) => acts.map((a) => `${res}:${a}`));

const ROLE_NAMES = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN: 'Admin',
  PHARMACIST: 'Pharmacist',
  INVENTORY_MANAGER: 'Inventory Manager',
  CASHIER: 'Cashier',
};

const DEFAULT_ROLES = [
  {
    name: ROLE_NAMES.SUPER_ADMIN,
    description: 'Full unrestricted access, including role management',
    isSystem: true,
    permissions: ['*'],
  },
  {
    name: ROLE_NAMES.ADMIN,
    description: 'Manages the pharmacy, staff and all operations',
    isSystem: true,
    permissions: ALL_PERMISSIONS.filter((p) => p !== 'roles:manage'),
  },
  {
    name: ROLE_NAMES.PHARMACIST,
    description: 'Dispenses medicines, manages prescriptions, customers and stock levels',
    isSystem: true,
    permissions: [
      'dashboard:read', 'medicines:read', 'medicines:write', 'medicines:export', 'categories:read',
      'inventory:read', 'batches:read', 'customers:read', 'customers:write',
      'sales:read', 'sales:read_all', 'sales:create', 'orders:read', 'orders:write',
      'payments:read', 'notifications:read', 'reports:read', 'suppliers:read',
    ],
  },
  {
    name: ROLE_NAMES.INVENTORY_MANAGER,
    description: 'Controls stock, batches, suppliers and purchasing',
    isSystem: true,
    permissions: [
      'dashboard:read', 'medicines:read', 'medicines:write', 'medicines:import', 'medicines:export',
      'categories:read', 'categories:write', 'inventory:read', 'inventory:write', 'batches:read', 'batches:write',
      'suppliers:read', 'suppliers:write', 'purchases:read', 'purchases:write', 'purchases:receive',
      'payments:read', 'reports:read', 'notifications:read',
    ],
  },
  {
    name: ROLE_NAMES.CASHIER,
    description: 'Operates the point of sale',
    isSystem: true,
    permissions: [
      'dashboard:read', 'medicines:read', 'categories:read', 'customers:read', 'customers:write',
      'sales:read', 'sales:create', 'orders:read', 'orders:write', 'notifications:read',
    ],
  },
];

const hasPermission = (userPermissions = [], required) =>
  userPermissions.includes('*') || userPermissions.includes(required);

module.exports = { PERMISSIONS, ALL_PERMISSIONS, ROLE_NAMES, DEFAULT_ROLES, hasPermission };
