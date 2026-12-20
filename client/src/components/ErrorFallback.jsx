import { Box, Typography, Button, Paper } from '@mui/material';
import ErrorOutlinedIcon from '@mui/icons-material/ErrorOutlined';
import PropTypes from 'prop-types';

function ErrorFallback({ error, resetErrorBoundary }) {
  const isServerError =
    error?.message?.toLowerCase().includes('server') ||
    error?.message?.toLowerCase().includes('connection') ||
    error?.message?.toLowerCase().includes('network');

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'background.default',
        p: 3,
      }}
    >
      <Paper
        elevation={3}
        sx={{
          p: 4,
          maxWidth: 480,
          textAlign: 'center',
          borderRadius: 2,
        }}
      >
        <ErrorOutlinedIcon
          sx={{ fontSize: 64, color: 'error.main', mb: 2 }}
        />
        <Typography variant="h5" component="h1" gutterBottom fontWeight={600}>
          {isServerError ? 'Server connection error' : 'Something went wrong'}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
          {error?.message || 'An unexpected error occurred. Please try again.'}
        </Typography>
        <Button
          variant="contained"
          onClick={resetErrorBoundary}
          size="large"
          sx={{ minWidth: 160 }}
        >
          Try again
        </Button>
      </Paper>
    </Box>
  );
}

ErrorFallback.propTypes = {
  error: PropTypes.shape({ message: PropTypes.string }),
  resetErrorBoundary: PropTypes.func.isRequired,
};

ErrorFallback.defaultProps = {
  error: null,
};

export default ErrorFallback;
