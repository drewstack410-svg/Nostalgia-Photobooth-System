const dotenv = require('dotenv');

// Load environment variables before Firebase Admin initializes.
dotenv.config();

const express = require('express');
const cors = require('cors');
const userRoutes = require('./routes/userRoutes');
const sessionRoutes = require('./routes/sessionRoutes');
const boothRoutes = require('./routes/boothRoutes');

const { firebaseAdminApp, getFirebaseAdminStatus } = require('./config/firebaseAdmin');
const { getR2Config } = require('./config/r2');

const app = express();
const PORT = process.env.PORT || 5000;

// Older Vercel rewrites can present every route as /server.js.
app.use((req, _res, next) => {
  if (req.path !== '/server.js') {
    next();
    return;
  }

  const originalPath = [
    req.headers['x-forwarded-uri'],
    req.headers['x-invoke-path'],
    req.headers['x-matched-path'],
  ].find((value) => typeof value === 'string' && value.startsWith('/') && value !== '/server.js');

  if (originalPath) {
    req.url = originalPath;
  }

  next();
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Basic route
app.get('/', (req, res) => {
  res.json({ message: 'E-Commerce Server is running!' });
});

// Health check route
app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    firebase: Boolean(firebaseAdminApp),
    firebaseAdmin: getFirebaseAdminStatus(),
    r2: getR2Config().ok,
  });
});

// User routes
app.use('/api/users', userRoutes);

// Booth gallery sessions
app.use('/api/sessions', sessionRoutes);

// Desktop booth identity and upload status
app.use('/api/booths', boothRoutes);

// Vercel invokes the exported Express app. Listen only for local runs.
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
  });
}

module.exports = app;
