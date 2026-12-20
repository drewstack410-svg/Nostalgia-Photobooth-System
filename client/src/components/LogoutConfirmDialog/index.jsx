import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Typography,
  Button,
} from '@mui/material';
import PropTypes from 'prop-types';

function LogoutConfirmDialog({ open, onClose, onConfirm, confirming = false }) {
  return (
    <Dialog
      open={open}
      onClose={confirming ? undefined : onClose}
      maxWidth="xs"
      fullWidth
      PaperProps={{
        sx: { borderRadius: 2 },
      }}
    >
      <DialogTitle sx={{ pb: 1 }}>
        <Typography variant="h6" fontWeight={600}>
          Sign out?
        </Typography>
      </DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary">
          You will need to sign in again to open the dashboard.
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
        <Button onClick={onClose} color="inherit" disabled={confirming}>
          Cancel
        </Button>
        <Button onClick={onConfirm} variant="contained" disabled={confirming}>
          {confirming ? 'Signing out...' : 'Sign Out'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

LogoutConfirmDialog.propTypes = {
  open: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
  confirming: PropTypes.bool,
};

export default LogoutConfirmDialog;
