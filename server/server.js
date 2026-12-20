const dotenv = require('dotenv');

// Load environment variables before Firebase Admin initializes.
dotenv.config();

const express = require('express');
const cors = require('cors');
const userRoutes = require('./routes/userRoutes');

const { firebaseAdminApp } = require('./config/firebaseAdmin');

const app = express();
const PORT = process.env.PORT || 5000;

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
  });
});

// User routes
app.use('/api/users', userRoutes);

// Vercel invokes the exported Express app. Listen only for local runs.
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
  });
}

module.exports = app;
