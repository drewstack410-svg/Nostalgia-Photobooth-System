import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Box, Dialog, IconButton, Skeleton } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { encodeSessionQr, sessionGalleryUrl } from '../../utils/sessionQr';

function SessionQr({ session, size = 72, fullscreen = true, queued = false }) {
  const url = sessionGalleryUrl(session);
  const [src, setSrc] = useState('');
  const [open, setOpen] = useState(false);
  const [near, setNear] = useState(!queued);
  const hostRef = useRef(null);

  useEffect(() => {
    if (!queued) return undefined;
    const node = hostRef.current;
    if (!node) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, { rootMargin: '180px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [queued, url]);

  useEffect(() => {
    let cancelled = false;
    if (!url || !near) return undefined;
    encodeSessionQr(url, size > 120 ? 600 : 240, queued)
      .then((dataUrl) => {
        if (!cancelled) setSrc(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setSrc('');
      });
    return () => {
      cancelled = true;
    };
  }, [url, size, queued, near]);

  if (!url) return null;

  const image = src ? (
    <Box
      component="img"
      src={src}
      alt="QR code for this session's digital copies"
      sx={{ width: size, height: size, display: 'block', borderRadius: 1, bgcolor: '#f5f0e1' }}
    />
  ) : (
    <Skeleton variant="rectangular" width={size} height={size} animation="wave" sx={{ borderRadius: 1 }} />
  );

  return (
    <Box ref={hostRef} sx={{ lineHeight: 0, flexShrink: 0 }}>
      {fullscreen ? (
        <Box
          component="button"
          type="button"
          aria-label="View session QR full screen"
          onClick={(event) => {
            event.stopPropagation();
            setOpen(true);
          }}
          sx={{
            p: 0,
            border: 0,
            bgcolor: 'transparent',
            cursor: 'zoom-in',
            lineHeight: 0,
          }}
        >
          {image}
        </Box>
      ) : image}
      {fullscreen ? (
        <Dialog
          fullScreen
          open={open}
          onClose={() => setOpen(false)}
          slotProps={{ paper: { sx: { bgcolor: '#111', border: 0 } } }}
        >
          <IconButton
            aria-label="Close full screen"
            onClick={() => setOpen(false)}
            sx={{
              position: 'absolute',
              zIndex: 1,
              top: 12,
              right: 12,
              color: 'white',
              bgcolor: 'rgba(0,0,0,.7)',
              '&:hover': { bgcolor: '#333' },
            }}
          >
            <CloseIcon />
          </IconButton>
          {open && src ? (
            <Box
              component="img"
              src={src}
              alt="QR code for this session's digital copies"
              sx={{ m: 'auto', width: 'min(80vw, 80dvh)', height: 'min(80vw, 80dvh)', objectFit: 'contain' }}
            />
          ) : null}
        </Dialog>
      ) : null}
    </Box>
  );
}

SessionQr.propTypes = {
  session: PropTypes.object,
  size: PropTypes.number,
  fullscreen: PropTypes.bool,
  queued: PropTypes.bool,
};

export default SessionQr;
