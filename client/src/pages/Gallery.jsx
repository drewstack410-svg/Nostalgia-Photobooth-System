import { Box, Paper, Typography } from '@mui/material';
import PhotoLibraryOutlinedIcon from '@mui/icons-material/PhotoLibraryOutlined';

function Gallery() {
  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: { xs: 1.5, sm: 2 },
        minHeight: { xs: 'calc(100dvh - 104px)', sm: 'calc(100dvh - 112px)' },
      }}
    >
      <Box>
        <Typography
          variant="h5"
          component="h1"
          sx={{ fontSize: { xs: '1.25rem', sm: '1.4rem' }, lineHeight: 1.2 }}
        >
          Gallery
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ mt: 0.25, fontSize: { xs: '0.95rem', sm: '1rem' } }}
        >
          Booth session photos
        </Typography>
      </Box>

      <Paper
        elevation={0}
        sx={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          px: { xs: 2, sm: 3 },
          py: { xs: 4, sm: 6 },
          borderRadius: 2,
          bgcolor: 'background.paper',
        }}
      >
        <PhotoLibraryOutlinedIcon
          sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }}
        />
        <Typography variant="h6" sx={{ fontSize: { xs: '1.05rem', sm: '1.15rem' } }}>
          No photos yet
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ mt: 0.5, maxWidth: 360 }}
        >
          Session photos will show here once they are available.
        </Typography>
      </Paper>
    </Box>
  );
}

export default Gallery;
