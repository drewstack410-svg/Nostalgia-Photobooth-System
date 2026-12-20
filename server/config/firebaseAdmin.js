/**
 * Firebase Admin SDK
 * Loads the service account from environment variables only.
 */

const { initializeApp, getApps, cert } = require('firebase-admin/app');

let firebaseAdminStatus = {
  configured: false,
  reason: 'not_initialized',
  hasProjectId: false,
  hasClientEmail: false,
  hasPrivateKey: false,
  hasServiceAccountJson: false,
};

function readEnv(name) {
  const value = process.env[name];
  if (value == null) return '';
  return String(value).trim().replace(/^['"]|['"]$/g, '');
}

function normalizePrivateKey(privateKey) {
  return String(privateKey || '')
    .replace(/^['"]|['"]$/g, '')
    .replace(/\\n/g, '\n');
}

function parseServiceAccountJson(raw) {
  const serviceAccount = JSON.parse(raw);
  if (serviceAccount.private_key) {
    serviceAccount.private_key = normalizePrivateKey(serviceAccount.private_key);
  }
  return serviceAccount;
}

function credentialFlags() {
  return {
    hasProjectId: Boolean(readEnv('FIREBASE_PROJECT_ID')),
    hasClientEmail: Boolean(readEnv('FIREBASE_CLIENT_EMAIL')),
    hasPrivateKey: Boolean(readEnv('FIREBASE_PRIVATE_KEY')),
    hasServiceAccountJson: Boolean(readEnv('FIREBASE_SERVICE_ACCOUNT')),
  };
}

function loadServiceAccount() {
  const serviceAccountJson = readEnv('FIREBASE_SERVICE_ACCOUNT');
  if (serviceAccountJson) {
    return parseServiceAccountJson(serviceAccountJson);
  }

  const privateKey = readEnv('FIREBASE_PRIVATE_KEY');
  const clientEmail = readEnv('FIREBASE_CLIENT_EMAIL');
  const projectId = readEnv('FIREBASE_PROJECT_ID');

  if (privateKey && clientEmail && projectId) {
    return {
      type: 'service_account',
      project_id: projectId,
      client_email: clientEmail,
      private_key: normalizePrivateKey(privateKey),
    };
  }

  return null;
}

function initFirebaseAdmin() {
  const existing = getApps();
  if (existing.length) return existing[0];

  const flags = credentialFlags();
  firebaseAdminStatus = {
    configured: false,
    reason: 'missing_credentials',
    hasProjectId: flags.hasProjectId,
    hasClientEmail: flags.hasClientEmail,
    hasPrivateKey: flags.hasPrivateKey,
    hasServiceAccountJson: flags.hasServiceAccountJson,
  };

  try {
    const serviceAccount = loadServiceAccount();
    if (!serviceAccount) {
      console.warn(
        'Firebase Admin is not configured. Set FIREBASE_PRIVATE_KEY, FIREBASE_CLIENT_EMAIL, and FIREBASE_PROJECT_ID in env.'
      );
      return null;
    }

    const projectId = readEnv('FIREBASE_PROJECT_ID') || serviceAccount.project_id;
    const app = initializeApp({
      credential: cert(serviceAccount),
      projectId,
    });

    firebaseAdminStatus = {
      ...firebaseAdminStatus,
      configured: true,
      reason: 'ready',
    };
    console.log(`Firebase Admin initialized for project ${projectId}`);
    return app;
  } catch (error) {
    firebaseAdminStatus = {
      ...firebaseAdminStatus,
      configured: false,
      reason: 'invalid_credentials',
    };
    console.error('Firebase Admin failed to initialize:', error.message);
    return null;
  }
}

const firebaseAdminApp = initFirebaseAdmin();

function getFirebaseAdminStatus() {
  return firebaseAdminStatus;
}

module.exports = {
  firebaseAdminApp,
  initFirebaseAdmin,
  getFirebaseAdminStatus,
};
