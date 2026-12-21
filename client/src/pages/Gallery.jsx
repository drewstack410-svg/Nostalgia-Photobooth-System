import { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  CardMedia,
  CircularProgress,
  InputAdornment,
  MenuItem,
  Paper,
  TextField,
  Typography,
  Switch,
  FormControlLabel,
} from '@mui/material';
import PhotoLibraryOutlinedIcon from '@mui/icons-material/PhotoLibraryOutlined';
import PhotoCameraOutlinedIcon from '@mui/icons-material/PhotoCameraOutlined';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import SearchIcon from '@mui/icons-material/Search';
import PlayCircleOutlinedIcon from '@mui/icons-material/PlayCircleOutlined';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { fetchBoothSessions, fetchGalleryBooths, fetchGallerySessions } from '../config/api';

async function loadAllSessions(token, signal) {
  const sessions = [];
  let offset = 0;
  while (!signal.aborted) {
    const page = await fetchGallerySessions(token, signal, { limit: 100, offset });
    sessions.push(...page.sessions);
    if (!(page.nextOffset > offset)) break;
    offset = Number(page.nextOffset);
  }
  return { booth: null, sessions };
}
import SessionDialog from '../components/SessionDialog';

const MEDIA_FILTERS = [
  { value: 'all', label: 'All media' },
  { value: 'photos', label: 'Photos' },
  { value: 'videos', label: 'Videos' },
];

const gridSx = {
  display: 'grid',
  gridTemplateColumns: {
    xs: 'repeat(2, minmax(0, 1fr))',
    sm: 'repeat(3, minmax(0, 1fr))',
    md: 'repeat(4, minmax(0, 1fr))',
    lg: 'repeat(5, minmax(0, 1fr))',
  },
  gap: { xs: 1, sm: 1.25 },
};

function formatSessionDate(value) {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return date.toLocaleString();
}

function formatSessionCode(code) {
  return String(code || '').trim().toUpperCase();
}

function sessionVideos(session) {
  return Array.isArray(session?.videos) ? session.videos.filter(Boolean) : [];
}

function sessionPhotos(session) {
  return Array.isArray(session?.photos) ? session.photos.filter(Boolean) : [];
}

function sessionSearchText(session) {
  return [session?.code, session?.title, formatSessionDate(session?.createdAt)]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function matchesMediaFilter(session, filter) {
  if (filter === 'photos') return sessionPhotos(session).length > 0 || Boolean(session?.printUrl);
  if (filter === 'videos') return sessionVideos(session).length > 0;
  return true;
}

function mediaSummary(session) {
  const photos = Number(session?.photoCount) || sessionPhotos(session).length;
  const videos = Number(session?.videoCount) || sessionVideos(session).length;
  const parts = [];
  parts.push(`${photos} photo${photos === 1 ? '' : 's'}`);
  if (videos) parts.push(`${videos} video${videos === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

function EmptyState({ title, detail, icon }) {
  return (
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
      {icon}
      <Typography variant="h6" sx={{ fontSize: { xs: '1.05rem', sm: '1.15rem' } }}>
        {title}
      </Typography>
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ mt: 0.5, maxWidth: 360 }}
      >
        {detail}
      </Typography>
    </Paper>
  );
}

function GalleryToolbar({
  query,
  onQueryChange,
  filter,
  onFilterChange,
  searchPlaceholder,
  showMediaFilter,
}) {
  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: { xs: 'column', sm: 'row' },
        gap: 1,
        alignItems: { xs: 'stretch', sm: 'center' },
      }}
    >
      <TextField
        size="small"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={searchPlaceholder}
        aria-label={searchPlaceholder}
        sx={{ flex: 1, minWidth: 0, '& .MuiInputBase-input': { fontSize: '1.02rem' } }}
        slotProps={{
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon sx={{ fontSize: 20, color: 'text.secondary' }} />
              </InputAdornment>
            ),
          },
        }}
      />
      {showMediaFilter ? (
        <TextField
          select
          size="small"
          label="Filter"
          value={filter}
          onChange={(event) => onFilterChange(event.target.value)}
          sx={{
            minWidth: { xs: '100%', sm: 160 },
            '& .MuiInputBase-input': { fontSize: '1.02rem' },
            '& .MuiInputLabel-root': { fontSize: '1.02rem' },
          }}
        >
          {MEDIA_FILTERS.map((option) => (
            <MenuItem key={option.value} value={option.value}>
              {option.label}
            </MenuItem>
          ))}
        </TextField>
      ) : null}
    </Box>
  );
}

function Gallery() {
  const { token, currentUser } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedBoothId = String(searchParams.get('booth') || '').trim();
  const allSessions = !selectedBoothId && searchParams.get('view') === 'all';
  const showSessions = allSessions || Boolean(selectedBoothId);
  const [booths, setBooths] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [selectedBooth, setSelectedBooth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [query, setQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState('all');

  useEffect(() => {
    setQuery('');
    setMediaFilter('all');
    setSelected(null);
  }, [selectedBoothId, allSessions]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    if (!currentUser || !token) {
      setBooths([]);
      setSessions([]);
      setSelectedBooth(null);
      setLoading(false);
      setError('Sign in to view photobooths.');
      return undefined;
    }

    setLoading(true);
    setError('');

    const load = showSessions
      ? (allSessions ? loadAllSessions(token, controller.signal)
        : fetchBoothSessions(token, selectedBoothId, controller.signal)).then((result) => {
          if (cancelled) return;
          setSelectedBooth(result.booth);
          setSessions(result.sessions);
        })
      : fetchGalleryBooths(token, controller.signal).then((result) => {
          if (cancelled) return;
          setBooths(result);
          setSessions([]);
          setSelectedBooth(null);
        });

    load
      .catch((err) => {
        if (cancelled || err.name === 'AbortError') return;
        setBooths([]);
        setSessions([]);
        setError(
          err.message ||
            (showSessions ? 'Failed to load sessions.' : 'Failed to load photobooths.'),
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentUser, token, selectedBoothId, allSessions, showSessions]);

  const openBooth = (boothId) => {
    setSelected(null);
    setSearchParams({ booth: boothId });
  };

  const backToBooths = () => {
    setSelected(null);
    setSearchParams({});
  };

  const filteredBooths = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return booths;
    return booths.filter((booth) => (booth.name || 'Unnamed booth').toLowerCase().includes(needle));
  }, [booths, query]);

  const filteredSessions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sessions.filter((session) => {
      if (!matchesMediaFilter(session, mediaFilter)) return false;
      if (!needle) return true;
      return sessionSearchText(session).includes(needle);
    });
  }, [sessions, query, mediaFilter]);

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: { xs: 1.25, sm: 1.5 },
        minHeight: { xs: 'calc(100dvh - 104px)', sm: 'calc(100dvh - 112px)' },
      }}
    >
      <Box>
        {selectedBoothId ? (
          <Button
            startIcon={<ArrowBackIcon />}
            onClick={backToBooths}
            sx={{ mb: 0.5, px: 0, minWidth: 0 }}
          >
            All photobooths
          </Button>
        ) : null}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Typography
          variant="h5"
          component="h1"
          sx={{ fontSize: { xs: '1.4rem', sm: '1.55rem' }, lineHeight: 1.2 }}
        >
          {selectedBoothId ? selectedBooth?.name || 'Booth sessions' : 'Gallery'}
        </Typography>
        <FormControlLabel
          sx={{ ml: 'auto', mr: 0 }}
          label="All sessions"
          labelPlacement="start"
          control={<Switch checked={allSessions} onChange={(_, checked) =>
            setSearchParams(checked ? { view: 'all' } : {})} />}
        />
        </Box>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ mt: 0.25, fontSize: { xs: '1.05rem', sm: '1.1rem' } }}
        >
          {selectedBoothId
            ? 'Sessions from this photobooth'
            : allSessions ? 'Sessions from all photobooths' : 'Choose a photobooth to view its sessions'}
        </Typography>
        {!loading && !error ? (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25, fontSize: '1.02rem' }}>
            {showSessions
              ? query.trim() || mediaFilter !== 'all'
                ? `${filteredSessions.length} of ${sessions.length} session${sessions.length === 1 ? '' : 's'}`
                : `${sessions.length} session${sessions.length === 1 ? '' : 's'}`
              : query.trim()
                ? `${filteredBooths.length} of ${booths.length} photobooth${booths.length === 1 ? '' : 's'}`
                : `${booths.length} photobooth${booths.length === 1 ? '' : 's'}`}
          </Typography>
        ) : null}
      </Box>

      {!loading && !error && (showSessions ? sessions.length > 0 : booths.length > 0) ? (
        <GalleryToolbar
          query={query}
          onQueryChange={setQuery}
          filter={mediaFilter}
          onFilterChange={setMediaFilter}
          searchPlaceholder={showSessions ? 'Search sessions' : 'Search photobooths'}
          showMediaFilter={showSessions}
        />
      ) : null}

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
      ) : error ? (
        <EmptyState
          title={showSessions ? 'Could not load sessions' : 'Could not load photobooths'}
          detail={error}
          icon={
            <PhotoLibraryOutlinedIcon
              sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }}
            />
          }
        />
      ) : showSessions ? (
        sessions.length === 0 ? (
          <EmptyState
            title="No sessions yet"
            detail="Sessions will show here after they upload."
            icon={
              <PhotoLibraryOutlinedIcon
                sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }}
              />
            }
          />
        ) : filteredSessions.length === 0 ? (
          <EmptyState
            title="No matching sessions"
            detail="Try another search or filter."
            icon={
              <PhotoLibraryOutlinedIcon
                sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }}
              />
            }
          />
        ) : (
          <Box sx={gridSx}>
            {filteredSessions.map((session) => (
              <Card
                key={session.code}
                elevation={0}
                sx={{
                  borderRadius: 1.5,
                  overflow: 'hidden',
                  bgcolor: 'background.paper',
                  border: '1px solid',
                  borderColor: 'divider',
                }}
              >
                <CardActionArea onClick={() => setSelected(session)}>
                  <Box sx={{ position: 'relative' }}>
                    {session.coverUrl ? (
                      <CardMedia
                        component="img"
                        image={session.coverUrl}
                        alt={formatSessionCode(session.code)}
                        sx={{ height: { xs: 96, sm: 112 }, objectFit: 'cover', bgcolor: '#efe4cc' }}
                      />
                    ) : (
                      <Box
                        sx={{
                          height: { xs: 96, sm: 112 },
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          bgcolor: '#efe4cc',
                        }}
                      >
                        <PhotoLibraryOutlinedIcon sx={{ color: 'primary.main', fontSize: 28 }} />
                      </Box>
                    )}
                    {sessionVideos(session).length ? (
                      <PlayCircleOutlinedIcon
                        sx={{
                          position: 'absolute',
                          right: 6,
                          bottom: 6,
                          color: '#fff8ea',
                          filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.55))',
                          fontSize: 22,
                        }}
                      />
                    ) : null}
                  </Box>
                  <CardContent sx={{ px: 1.15, py: 1.1, '&:last-child': { pb: 1.1 } }}>
                    <Typography
                      variant="subtitle2"
                      sx={{
                        fontWeight: 800,
                        fontSize: { xs: '1.05rem', sm: '1.15rem' },
                        letterSpacing: '0.06em',
                        lineHeight: 1.2,
                        fontFamily: '"Source Sans 3", "Segoe UI", sans-serif',
                      }}
                      noWrap
                    >
                      {formatSessionCode(session.code)}
                    </Typography>
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      sx={{ fontSize: { xs: '0.92rem', sm: '0.98rem' }, lineHeight: 1.3, mt: 0.2 }}
                      noWrap
                    >
                      {formatSessionDate(session.createdAt)}
                    </Typography>
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      sx={{ fontSize: { xs: '0.92rem', sm: '0.98rem' }, lineHeight: 1.3 }}
                      noWrap
                    >
                      {mediaSummary(session)}
                    </Typography>
                  </CardContent>
                </CardActionArea>
              </Card>
            ))}
          </Box>
        )
      ) : booths.length === 0 ? (
        <EmptyState
          title="No photobooths yet"
          detail="Photobooths appear here after a desktop booth registers."
          icon={
            <PhotoCameraOutlinedIcon
              sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }}
            />
          }
        />
      ) : filteredBooths.length === 0 ? (
        <EmptyState
          title="No matching photobooths"
          detail="Try another search."
          icon={
            <PhotoCameraOutlinedIcon
              sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }}
            />
          }
        />
      ) : (
        <Box sx={gridSx}>
          {filteredBooths.map((booth) => (
            <Card
              key={booth.id}
              elevation={0}
              sx={{
                borderRadius: 1.5,
                overflow: 'hidden',
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
              }}
            >
              <CardActionArea onClick={() => openBooth(booth.id)}>
                <Box
                  sx={{
                    height: { xs: 72, sm: 84 },
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    bgcolor: '#efe4cc',
                  }}
                >
                  <PhotoCameraOutlinedIcon sx={{ fontSize: 28, color: 'primary.main' }} />
                </Box>
                <CardContent sx={{ px: 1.15, py: 1.1, '&:last-child': { pb: 1.1 } }}>
                  <Typography
                    variant="subtitle2"
                    sx={{ fontWeight: 700, fontSize: { xs: '1.02rem', sm: '1.1rem' }, lineHeight: 1.25 }}
                    noWrap
                  >
                    {booth.name || 'Unnamed booth'}
                  </Typography>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ fontSize: { xs: '0.92rem', sm: '0.98rem' }, lineHeight: 1.3 }}
                    noWrap
                  >
                    {booth.sessionCount || 0} session{(booth.sessionCount || 0) === 1 ? '' : 's'}
                  </Typography>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ fontSize: { xs: '0.92rem', sm: '0.98rem' }, lineHeight: 1.3 }}
                    noWrap
                  >
                    {booth.lastSessionAt
                      ? `Last ${formatSessionDate(booth.lastSessionAt)}`
                      : 'No sessions yet'}
                  </Typography>
                </CardContent>
              </CardActionArea>
            </Card>
          ))}
        </Box>
      )}

      <SessionDialog session={selected} onClose={() => setSelected(null)} />
    </Box>
  );
}

export default Gallery;
