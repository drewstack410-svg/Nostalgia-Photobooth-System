import { useEffect, useState } from 'react';
import {
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  CardMedia,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Paper,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import PhotoLibraryOutlinedIcon from '@mui/icons-material/PhotoLibraryOutlined';
import { useAuth } from '../contexts/AuthContext';
import { fetchGallerySessions } from '../config/api';

function formatSessionDate(value) {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return date.toLocaleString();
}

function Gallery() {
  const { token, currentUser } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    if (!currentUser || !token) {
      setSessions([]);
      setTotal(0);
      setNextOffset(null);
      setLoading(false);
      setError('Sign in to view booth sessions.');
      return undefined;
    }

    setLoading(true);
    setError('');

    fetchGallerySessions(token, controller.signal, { limit: 24, offset: 0 })
      .then((result) => {
        if (cancelled) return;
        setSessions(result.sessions);
        setTotal(result.total);
        setNextOffset(result.nextOffset);
      })
      .catch((err) => {
        if (cancelled || err.name === 'AbortError') return;
        setSessions([]);
        setTotal(0);
        setNextOffset(null);
        setError(err.message || 'Failed to load booth sessions.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentUser, token]);

  const handleLoadMore = async () => {
    if (nextOffset == null || loadingMore || !token) return;
    setLoadingMore(true);
    try {
      const result = await fetchGallerySessions(token, undefined, {
        limit: 24,
        offset: nextOffset,
      });
      setSessions((current) => [...current, ...result.sessions]);
      setTotal(result.total);
      setNextOffset(result.nextOffset);
    } catch (err) {
      setError(err.message || 'Failed to load more booth sessions.');
    } finally {
      setLoadingMore(false);
    }
  };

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
        {!loading && !error && total > 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
            {total} session{total === 1 ? '' : 's'}
          </Typography>
        ) : null}
      </Box>

      {loading ? (
        <Paper
          elevation={0}
          sx={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 2,
            bgcolor: 'background.paper',
          }}
        >
          <CircularProgress size={28} />
        </Paper>
      ) : error || sessions.length === 0 ? (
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
            {error ? 'Could not load sessions' : 'No photos yet'}
          </Typography>
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ mt: 0.5, maxWidth: 360 }}
          >
            {error || 'Session photos will show here once they are available.'}
          </Typography>
        </Paper>
      ) : (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: {
              xs: '1fr',
              sm: 'repeat(2, minmax(0, 1fr))',
              md: 'repeat(3, minmax(0, 1fr))',
            },
            gap: { xs: 1.5, sm: 2 },
          }}
        >
          {sessions.map((session) => (
            <Card
              key={session.code}
              elevation={0}
              sx={{
                borderRadius: 2,
                overflow: 'hidden',
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
              }}
            >
              <CardActionArea onClick={() => setSelected(session)}>
                {session.coverUrl ? (
                  <CardMedia
                    component="img"
                    image={session.coverUrl}
                    alt={`Session ${session.code}`}
                    sx={{ height: 220, objectFit: 'cover', bgcolor: '#efe4cc' }}
                  />
                ) : (
                  <Box
                    sx={{
                      height: 220,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      bgcolor: '#efe4cc',
                    }}
                  >
                    <PhotoLibraryOutlinedIcon sx={{ color: 'primary.main' }} />
                  </Box>
                )}
                <CardContent>
                  <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                    Session {session.code}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {formatSessionDate(session.createdAt)}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {session.photoCount} photo{session.photoCount === 1 ? '' : 's'}
                  </Typography>
                </CardContent>
              </CardActionArea>
            </Card>
          ))}
        </Box>
      )}

      {nextOffset != null && !loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', pb: 1 }}>
          <Button variant="contained" onClick={handleLoadMore} disabled={loadingMore}>
            {loadingMore ? 'Loading...' : 'Load more sessions'}
          </Button>
        </Box>
      ) : null}

      <Dialog
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          {selected ? `Session ${selected.code}` : 'Session'}
          <IconButton onClick={() => setSelected(null)} aria-label="Close session">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent>
          {selected?.printUrl ? (
            <Box
              component="img"
              src={selected.printUrl}
              alt={`Print for session ${selected.code}`}
              sx={{ width: '100%', borderRadius: 1, mb: 2, bgcolor: '#efe4cc' }}
            />
          ) : null}
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, minmax(0, 1fr))' },
              gap: 1.25,
            }}
          >
            {(selected?.photos || []).map((photo) => (
              <Box
                key={photo}
                component="img"
                src={photo}
                alt=""
                sx={{ width: '100%', borderRadius: 1, bgcolor: '#efe4cc' }}
              />
            ))}
          </Box>
        </DialogContent>
      </Dialog>
    </Box>
  );
}

export default Gallery;
