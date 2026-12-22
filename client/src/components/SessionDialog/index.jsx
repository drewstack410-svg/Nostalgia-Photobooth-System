import { useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import {
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import DownloadIcon from '@mui/icons-material/Download';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import SessionQr from '../SessionQr';
import { sessionGalleryUrl } from '../../utils/sessionQr';

function formatSessionCode(code) {
  return String(code || '').trim().toUpperCase();
}

function sessionPhotos(session) {
  return Array.isArray(session?.photos) ? session.photos.filter(Boolean) : [];
}

function sessionVideos(session) {
  return Array.isArray(session?.videos) ? session.videos.filter(Boolean) : [];
}

function fileNameFromUrl(url, fallback) {
  try {
    const path = new URL(url).pathname;
    const name = decodeURIComponent(path.split('/').pop() || '');
    return name || fallback;
  } catch {
    return fallback;
  }
}

async function downloadUrl(url, filename) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Download failed');
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(href);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

const dialogPadding = { xs: 2, sm: 3, lg: 4 };
const mediaStyle = {
  display: 'block',
  width: '100%',
  objectFit: 'contain',
  borderRadius: 1.5,
  bgcolor: '#efe4cc',
};

function SectionTitle({ children }) {
  return (
    <Typography component="h3" variant="subtitle1" sx={{ mb: 1.25, fontWeight: 700, lineHeight: 1.3 }}>
      {children}
    </Typography>
  );
}

SectionTitle.propTypes = {
  children: PropTypes.node.isRequired,
};

function Preview({ src, label, video = false, sx }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ButtonBase
        aria-label={`View ${label} full screen`}
        onClick={() => setOpen(true)}
        sx={{
          display: 'flex', width: '100%', borderRadius: 1.5, cursor: 'zoom-in',
          '&:hover, &.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
        }}
      >
        {video ? (
          <Box component="video" src={src} muted playsInline preload="metadata" sx={sx} />
        ) : (
          <Box component="img" src={src} alt={label} sx={sx} />
        )}
        <FullscreenIcon sx={{
          position: 'absolute', top: 8, right: 8, bgcolor: 'rgba(0,0,0,.65)',
          color: 'white', borderRadius: 1, p: 0.5, fontSize: 32,
        }} />
      </ButtonBase>
      <Dialog
        fullScreen
        open={open}
        aria-label={label}
        onClose={() => setOpen(false)}
        slotProps={{ paper: { sx: { bgcolor: '#111', border: 0, overflow: 'hidden' } } }}
      >
        <IconButton
          aria-label="Close full screen"
          onClick={() => setOpen(false)}
          sx={{
            position: 'absolute', zIndex: 1, top: 12, right: 12, color: 'white',
            bgcolor: 'rgba(0,0,0,.7)', '&:hover': { bgcolor: '#333' },
          }}
        >
          <CloseIcon />
        </IconButton>
        {open && (
          <Box
            component={video ? 'video' : 'img'}
            src={src}
            {...(video ? { controls: true, autoPlay: true, playsInline: true, 'aria-label': label } : { alt: label })}
            sx={{ width: '100%', height: '100%', objectFit: 'contain' }}
          />
        )}
      </Dialog>
    </>
  );
}

Preview.propTypes = {
  src: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  video: PropTypes.bool,
  sx: PropTypes.object.isRequired,
};

function SessionDialog({ session, onClose }) {
  const code = formatSessionCode(session?.code);
  const photos = sessionPhotos(session);
  const videos = sessionVideos(session);
  const printUrl = session?.printUrl || '';
  const galleryUrl = sessionGalleryUrl(session);
  const [downloading, setDownloading] = useState(false);

  const files = useMemo(() => {
    const next = [];
    if (printUrl) next.push({ url: printUrl, name: `${code || 'session'}_strip.png` });
    photos.forEach((url, index) => {
      next.push({
        url,
        name: fileNameFromUrl(url, `${code || 'session'}_photo_${index + 1}.jpg`),
      });
    });
    videos.forEach((url, index) => {
      next.push({
        url,
        name: fileNameFromUrl(url, `${code || 'session'}_video_${index + 1}.mp4`),
      });
    });
    return next;
  }, [printUrl, photos, videos, code]);

  const handleDownload = async () => {
    if (!files.length) return;
    setDownloading(true);
    try {
      for (const file of files) {
        await downloadUrl(file.url, file.name);
      }
    } finally {
      setDownloading(false);
    }
  };

  const hasCaptures = photos.length > 0 || videos.length > 0;
  const splitLayout = (printUrl || galleryUrl) && hasCaptures;

  return (
    <Dialog
      open={Boolean(session)}
      onClose={onClose}
      maxWidth={false}
      slotProps={{
        paper: {
          sx: {
            m: { xs: 0, sm: 2, md: 3 },
            width: { xs: '100%', sm: 'calc(100% - 32px)', md: 'calc(100% - 48px)' },
            maxWidth: hasCaptures ? 1280 : 720,
            maxHeight: { xs: '100dvh', sm: 'calc(100dvh - 32px)', md: 'calc(100dvh - 48px)' },
            height: { xs: '100dvh', sm: 'auto' },
            borderRadius: { xs: 0, sm: 2.5 },
            overflow: 'hidden',
          },
        },
      }}
    >
      <DialogTitle
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1,
          px: dialogPadding,
          py: { xs: 1.5, sm: 2 },
        }}
      >
        <Box component="span" sx={{ minWidth: 0 }}>
          <Typography
            component="span"
            sx={{
              display: 'block',
              fontWeight: 800,
              letterSpacing: '0.06em',
              fontSize: { xs: '1.25rem', sm: '1.4rem' },
              fontFamily: '"Source Sans 3", "Segoe UI", sans-serif',
              lineHeight: 1.2,
              overflowWrap: 'anywhere',
            }}
          >
            {code}
          </Typography>
          <Typography
            component="span"
            variant="body2"
            color="text.secondary"
            sx={{ display: 'block', fontSize: '0.95rem' }}
          >
            {[
              photos.length ? `${photos.length} photo${photos.length === 1 ? '' : 's'}` : '',
              videos.length ? `${videos.length} video${videos.length === 1 ? '' : 's'}` : '',
              session?.email || 'N/A',
            ]
              .filter(Boolean)
              .join(' · ')}
          </Typography>
        </Box>
        <IconButton onClick={onClose} aria-label="Close session" sx={{ p: 1.25 }}>
          <CloseIcon />
        </IconButton>
      </DialogTitle>

      <DialogContent
        dividers
        sx={{
          px: dialogPadding,
          py: { xs: 2, sm: 2.5 },
          display: 'grid',
          gridTemplateColumns: {
            xs: 'minmax(0, 1fr)',
            md: splitLayout ? 'minmax(0, 1fr) minmax(0, 2fr)' : 'minmax(0, 1fr)',
          },
          gap: { xs: 2.5, md: 3, lg: 4 },
          alignItems: 'start',
          alignContent: 'start',
          overscrollBehavior: 'contain',
        }}
      >
        {printUrl || galleryUrl ? (
          <Box
            component="section"
            sx={{
              '@media (min-width: 900px) and (min-height: 560px)': {
                position: 'sticky',
                top: 0,
              },
            }}
          >
            {printUrl ? (
              <>
            <SectionTitle>Photo strip</SectionTitle>
            <Preview
              src={printUrl}
              label={`Strip for ${code}`}
              sx={{
                ...mediaStyle,
                width: 'auto',
                maxWidth: '100%',
                maxHeight: splitLayout
                  ? { xs: '48dvh', md: 'max(200px, calc(100dvh - 300px))' }
                  : '65dvh',
                mx: 'auto',
                borderRadius: 1,
                boxShadow: 1,
              }}
            />
              </>
            ) : null}
            {galleryUrl ? (
              <Box sx={{ mt: printUrl ? 2.5 : 0, textAlign: 'center' }}>
                <SectionTitle>Digital copies</SectionTitle>
                <Box sx={{ display: 'flex', justifyContent: 'center' }}>
                  <SessionQr session={session} size={220} />
                </Box>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  Scan to open this session&apos;s photos.
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }}
                >
                  {galleryUrl}
                </Typography>
              </Box>
            ) : null}
          </Box>
        ) : null}

        {hasCaptures ? (
          <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 3 }}>
            {photos.length > 0 && (
              <Box component="section">
                <SectionTitle>Photos</SectionTitle>
                <Box
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: {
                      xs: photos.length === 1 ? '1fr' : 'repeat(2, minmax(0, 1fr))',
                      sm: `repeat(${Math.min(photos.length, 4)}, minmax(0, 1fr))`,
                    },
                    gap: { xs: 1, sm: 1.5 },
                  }}
                >
                  {photos.map((photo, index) => (
                    <Preview
                      key={photo}
                      src={photo}
                      label={`${code} photo ${index + 1}`}
                      sx={{
                        ...mediaStyle,
                        aspectRatio: photos.length === 1 ? 'auto' : '3 / 4',
                        maxHeight: photos.length === 1 ? '40dvh' : 280,
                      }}
                    />
                  ))}
                </Box>
              </Box>
            )}

            {videos.length > 0 && (
              <Box component="section">
                <SectionTitle>Videos</SectionTitle>
                <Box
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 230px), 1fr))',
                    gap: 2,
                  }}
                >
                  {videos.map((video, index) => {
                    const label = index === 0 ? 'Strip video' : `Clip ${index}`;
                    return (
                      <Box component="figure" key={video} sx={{ m: 0, minWidth: 0 }}>
                        <Preview
                          video
                          label={label}
                          src={video}
                          sx={{
                            ...mediaStyle,
                            bgcolor: '#2d1f14',
                            aspectRatio: '4 / 3',
                            maxHeight: videos.length === 1 ? '45dvh' : 260,
                          }}
                        />
                        <Typography
                          component="figcaption"
                          variant="body2"
                          sx={{ mt: 0.75, fontWeight: 600, fontSize: '0.95rem' }}
                        >
                          {label}
                        </Typography>
                      </Box>
                    );
                  })}
                </Box>
              </Box>
            )}
          </Box>
        ) : null}

        {!files.length ? (
          <Typography color="text.secondary">No files are available for this session.</Typography>
        ) : null}
      </DialogContent>

      <DialogActions
        disableSpacing
        sx={{
          px: dialogPadding,
          py: 1.5,
          pb: 'max(12px, env(safe-area-inset-bottom))',
          gap: 1.5,
          flexWrap: 'wrap',
          '& .MuiButton-root': {
            flex: { xs: '1 1 130px', sm: '0 0 auto' },
            minHeight: 44,
            px: { xs: 1, sm: 2 },
          },
        }}
      >
        {galleryUrl ? (
          <Button
            href={galleryUrl}
            target="_blank"
            rel="noopener noreferrer"
            startIcon={<OpenInNewIcon />}
            color="inherit"
          >
            Open gallery
          </Button>
        ) : null}
        <Button
          onClick={handleDownload}
          startIcon={<DownloadIcon />}
          variant="contained"
          disabled={!files.length || downloading}
          sx={{
            background: 'none',
            bgcolor: 'primary.main',
            border: 0,
            boxShadow: 'none',
            '&:hover': { background: 'none', bgcolor: 'primary.light', boxShadow: 'none' },
          }}
        >
          {downloading ? 'Downloading…' : 'Download all'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

SessionDialog.propTypes = {
  session: PropTypes.object,
  onClose: PropTypes.func.isRequired,
};

export default SessionDialog;
