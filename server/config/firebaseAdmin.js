/**
 * Firebase Admin SDK
 * Loads the service account from server env.
 */

const fs = require('fs');
const path = require('path');
const { initializeApp, getApps, cert } = require('firebase-admin/app');

function resolveServiceAccountPath() {
  const configured =
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS;

  if (!configured) return null;

  return path.isAbsolute(configured)
    ? configured
    : path.resolve(__dirname, '..', configured);
}

function initFirebaseAdmin() {
  const existing = getApps();
  if (existing.length) return existing[0];

  const accountPath = resolveServiceAccountPath();
  if (!accountPath || !fs.existsSync(accountPath)) {
    console.warn('Firebase Admin is not configured. Set FIREBASE_SERVICE_ACCOUNT_PATH in server/.env.');
    return null;
  }

  const serviceAccount = JSON.parse(fs.readFileSync(accountPath, 'utf8'));
  const projectId = process.env.FIREBASE_PROJECT_ID || serviceAccount.project_id;

  const app = initializeApp({
    credential: cert(serviceAccount),
    projectId,
  });

  console.log(`Firebase Admin initialized for project ${projectId}`);
  return app;
}

const firebaseAdminApp = initFirebaseAdmin();

module.exports = {
  firebaseAdminApp,
  initFirebaseAdmin,
};
