/**
 * Session controller
 * Lists booth gallery sessions for the dashboard.
 */

const { listGallerySessions } = require('../services/r2Sessions');

async function getAll(req, res) {
  try {
    const result = await listGallerySessions({
      limit: req.query.limit,
      offset: req.query.offset,
      preview: req.query.preview === '1',
    });
    return res.json({
      success: true,
      data: result.sessions,
      total: result.total,
      nextOffset: result.nextOffset,
    });
  } catch (error) {
    const status = error.status || 502;
    return res.status(status).json({
      success: false,
      error: error.message || 'Failed to load booth sessions.',
    });
  }
}

module.exports = {
  getAll,
};
