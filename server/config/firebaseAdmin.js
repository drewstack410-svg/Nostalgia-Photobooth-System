/**
 * Firebase Admin SDK
 * Loads the service account from Vercel/server env, then a local JSON file.
 */

const fs = require('fs');
const path = require('path');
const { initializeApp, getApps, cert } = require('firebase-admin/app');

function normalizePrivateKey(privateKey) {
  return String(privateKey || '').replace(/\\n/g, '\n');
}

function resolveServiceAccountPath() {
  const configured =
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS;

  if (!configured) return null;

  return path.isAbsolute(configured)
    ? configured
    : path.resolve(__dirname, '..', configured);
}

function loadServiceAccount() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    if (serviceAccount.private_key) {
      serviceAccount.private_key = normalizePrivateKey(serviceAccount.private_key);
    }
    return serviceAccount;
  }

  const privateKey = process.env.FIREBASE_PRIVATE_KEY;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const projectId = process.env.FIREBASE_PROJECT_ID;

  if (privateKey && clientEmail && projectId) {
    return {
      type: 'service_account',
      project_id: projectId,
      client_email: clientEmail,
      private_key: normalizePrivateKey(privateKey),
    };
  }

  const accountPath = resolveServiceAccountPath();
  if (!accountPath || !fs.existsSync(accountPath)) {
    return null;
  }

  return JSON.parse(fs.readFileSync(accountPath, 'utf8'));
}

function initFirebaseAdmin() {
  const existing = getApps();
  if (existing.length) return existing[0];

  try {
    const serviceAccount = loadServiceAccount();
    if (!serviceAccount) {
      console.warn(
        'Firebase Admin is not configured. Set FIREBASE_SERVICE_ACCOUNT or FIREBASE_PRIVATE_KEY, FIREBASE_CLIENT_EMAIL, and FIREBASE_PROJECT_ID.'
      );
      return null;
    }

    const projectId = process.env.FIREBASE_PROJECT_ID || serviceAccount.project_id;
    const app = initializeApp({
      credential: cert(serviceAccount),
      projectId,
    });

    console.log(`Firebase Admin initialized for project ${projectId}`);
    return app;
  } catch (error) {
    console.error('Firebase Admin failed to initialize:', error.message);
    return null;
  }
}

const firebaseAdminApp = initFirebaseAdmin();

module.exports = {
  firebaseAdminApp,
  initFirebaseAdmin,
};
