/**
 * User model
 * Basic user schema and in-memory store (replace with DB when ready)
 */

const users = [];
let nextId = 1;

/**
 * User schema shape
 * @typedef {Object} User
 * @property {number} id - Unique ID
 * @property {string} email - User email
 * @property {string} displayName - Display name
 * @property {string} [uid] - Firebase UID (when synced from auth)
 * @property {Date} createdAt - Created timestamp
 * @property {Date} updatedAt - Updated timestamp
 */

/**
 * Create a new user object
 * @param {Object} data - User data
 * @returns {User}
 */
function createUser(data) {
  const now = new Date();
  return {
    id: nextId++,
    email: data.email || '',
    displayName: data.displayName || '',
    uid: data.uid || null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Find all users
 * @returns {User[]}
 */
function findAll() {
  return [...users];
}

/**
 * Find user by ID
 * @param {number} id
 * @returns {User|undefined}
 */
function findById(id) {
  return users.find((u) => u.id === Number(id));
}

/**
 * Find user by email
 * @param {string} email
 * @returns {User|undefined}
 */
function findByEmail(email) {
  return users.find((u) => u.email === email);
}

/**
 * Find user by Firebase UID
 * @param {string} uid
 * @returns {User|undefined}
 */
function findByUid(uid) {
  return users.find((u) => u.uid === uid);
}

/**
 * Add a user
 * @param {Object} data
 * @returns {User}
 */
function add(data) {
  const user = createUser(data);
  users.push(user);
  return user;
}

/**
 * Update a user
 * @param {number} id
 * @param {Object} data
 * @returns {User|null}
 */
function update(id, data) {
  const user = findById(id);
  if (!user) return null;
  const allowed = ['email', 'displayName', 'uid'];
  allowed.forEach((key) => {
    if (data[key] !== undefined) user[key] = data[key];
  });
  user.updatedAt = new Date();
  return user;
}

/**
 * Remove a user
 * @param {number} id
 * @returns {boolean}
 */
function remove(id) {
  const idx = users.findIndex((u) => u.id === Number(id));
  if (idx === -1) return false;
  users.splice(idx, 1);
  return true;
}

module.exports = {
  createUser,
  findAll,
  findById,
  findByEmail,
  findByUid,
  add,
  update,
  remove,
};
