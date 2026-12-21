import { useEffect, useRef, useState } from 'react';
import {
  Box,
  Breadcrumbs,
  Button,
  Card,
  CardMedia,
  FormControlLabel,
  InputAdornment,
  Link,
  MenuItem,
  Paper,
  Skeleton,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import PhotoCameraOutlinedIcon from '@mui/icons-material/PhotoCameraOutlined';
import SearchIcon from '@mui/icons-material/Search';

export const PAGE_SIZE = 8;
export const galleryCache = new Map();

const MEDIA_FILTERS = [
  { value: 'all', label: 'All media' },
  { value: 'photos', label: 'Photos' },
  { value: 'videos', label: 'Videos' },
];
const BOOTH_TYPE_FILTERS = [
  { value: 'all', label: 'All booth types' },
  { value: 'enclose', label: 'Enclose' },
  { value: 'newspaper', label: 'Newspaper' },
  { value: 'receipt', label: 'Receipt' },
  { value: 'polaroid', label: 'Polaroid' },
];

export const gridSx = {
  display: 'grid',
  gridTemplateColumns: {
    xs: 'repeat(2, minmax(0, 1fr))',
    sm: 'repeat(3, minmax(0, 1fr))',
    md: 'repeat(4, minmax(0, 1fr))',
    lg: 'repeat(6, minmax(0, 1fr))',
    xl: 'repeat(7, minmax(0, 1fr))',
  },
  gap: { xs: 0.75, sm: 1 },
};

export const pageSx = {
  display: 'flex',
  flexDirection: 'column',
  gap: { xs: 0.75, sm: 1 },
  minHeight: { xs: 'calc(100dvh - 96px)', sm: 'calc(100dvh - 112px)' },
};

export const cardSx = {
  borderRadius: 1,
  overflow: 'hidden',
  bgcolor: 'background.paper',
  border: '1px solid',
  borderColor: 'divider',
  minWidth: 0,
};

export const cardBodySx = {
  px: { xs: 0.75, sm: 1 },
  py: { xs: 0.6, sm: 0.75 },
  '&:last-child': { pb: { xs: 0.6, sm: 0.75 } },
};

export const cardTitleSx = {
  fontWeight: 700,
  fontSize: { xs: '0.88rem', sm: '0.95rem' },
  lineHeight: 1.2,
};

export const cardMetaSx = {
  fontSize: { xs: '0.74rem', sm: '0.8rem' },
  lineHeight: 1.25,
  mt: 0.15,
};

export const tileSx = {
  aspectRatio: '1 / 1',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  bgcolor: '#efe4cc',
};

const fieldSx = {
  width: '100%',
  minWidth: 0,
  '& .MuiOutlinedInput-root': { borderRadius: 1 },
  '& .MuiInputBase-input': { fontSize: { xs: '0.86rem', sm: '0.92rem' } },
  '& .MuiInputLabel-root': { fontSize: { xs: '0.86rem', sm: '0.92rem' } },
};

export function formatSessionDate(value) {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return date.toLocaleString();
}

export function formatShortDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString();
}

export function formatSessionCode(code) {
  return String(code || '').trim().toUpperCase();
}

const BOOTH_MODE_LABELS = {
  enclose: 'Enclose',
  newspaper: 'Newspaper',
  receipt: 'Receipt',
  polaroid: 'Polaroid',
};

export function boothModeLabel(mode) {
  return BOOTH_MODE_LABELS[String(mode || '').trim().toLowerCase()] || '';
}

export function sessionVideos(session) {
  return Array.isArray(session?.videos) ? session.videos.filter(Boolean) : [];
}

export function sessionPhotos(session) {
  return Array.isArray(session?.photos) ? session.photos.filter(Boolean) : [];
}

export function sessionSearchText(session) {
  return [session?.code, session?.title, session?.email, formatSessionDate(session?.createdAt)]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function matchesMediaFilter(session, filter) {
  if (filter === 'photos') return sessionPhotos(session).length > 0 || Boolean(session?.printUrl);
  if (filter === 'videos') return sessionVideos(session).length > 0;
  return true;
}

export function mediaSummary(session) {
  const photos = Number(session?.photoCount) || sessionPhotos(session).length;
  const videos = Number(session?.videoCount) || sessionVideos(session).length;
  const parts = [];
  parts.push(`${photos} photo${photos === 1 ? '' : 's'}`);
  if (videos) parts.push(`${videos} video${videos === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

export function matchesDate(timestamp, day) {
  if (!day) return true;
  if (!timestamp) return false;
  const date = new Date(timestamp);
  return date.getFullYear() === Number(day.slice(0, 4)) &&
    date.getMonth() + 1 === Number(day.slice(5, 7)) && date.getDate() === Number(day.slice(8));
}

export function EmptyState({ title, detail, icon }) {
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
        px: { xs: 1.5, sm: 3 },
        py: { xs: 3, sm: 6 },
        borderRadius: 1,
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

export function GallerySkeletons({ sessions, count = 8 }) {
  return Array.from({ length: count }, (_, i) => (
    <Card key={i} elevation={0} aria-hidden="true" sx={{ borderRadius: 1, overflow: 'hidden' }}>
      <Skeleton variant="rectangular" animation="wave" sx={{ aspectRatio: '1 / 1' }} />
      <Box sx={{ px: { xs: 0.75, sm: 1 }, py: { xs: 0.6, sm: 0.75 }, display: 'flex', alignItems: 'center', gap: 0.75 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Skeleton width="65%" />
          <Skeleton width="45%" />
        </Box>
        {sessions ? <Skeleton variant="rectangular" animation="wave" sx={{ width: { xs: 40, sm: 44 }, height: { xs: 40, sm: 44 }, borderRadius: 1, flexShrink: 0 }} /> : null}
      </Box>
    </Card>
  ));
}

export function LoadingImage({ image, alt, sx, onError }) {
  const [pending, setPending] = useState(true);
  return (
    <Box sx={{ ...sx, position: 'relative', width: '100%' }}>
      {pending && <Skeleton variant="rectangular" animation="wave" width="100%" height="100%"
        sx={{ position: 'absolute', inset: 0 }} />}
      <CardMedia component="img" image={image} alt={alt} loading="lazy" decoding="async"
        onLoad={() => setPending(false)}
        onError={event => { setPending(false); onError(event); }}
        sx={{ height: '100%', objectFit: 'cover', opacity: pending ? 0 : 1 }} />
    </Box>
  );
}

export function useNearEnd(enabled, onNearEnd) {
  const ref = useRef(null);
  useEffect(() => {
    const node = ref.current;
    if (!enabled || !node) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) onNearEnd();
    }, { rootMargin: '240px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, onNearEnd]);
  return ref;
}

export function BoothThumbnail({ images = [] }) {
  const [index, setIndex] = useState(0);
  return images[index] ? (
    <LoadingImage key={images[index]} image={images[index]} alt=""
      onError={() => setIndex(i => i + 1)}
      sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
  ) : <PhotoCameraOutlinedIcon sx={{ fontSize: 28, color: 'primary.main' }} />;
}

function GalleryToolbar({ query, onQueryChange, searchPlaceholder }) {
  return (
    <TextField
      size="small"
      value={query}
      onChange={(event) => onQueryChange(event.target.value)}
      placeholder={searchPlaceholder}
      aria-label={searchPlaceholder}
      sx={{ width: '100%', ...fieldSx }}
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
  );
}

function GalleryFilters({
  day, setDay,
  filter,
  onFilterChange,
  boothType,
  onBoothTypeChange,
  showMediaFilter,
  showBoothTypeFilter,
}) {
  const filterCount = 1 + Number(Boolean(showBoothTypeFilter)) + Number(Boolean(showMediaFilter));
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: {
          xs: filterCount > 1 ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
          md: `repeat(${filterCount}, minmax(120px, max-content))`,
        },
        alignItems: 'center',
        gap: 1,
        width: { xs: '100%', md: 'auto' },
      }}
    >
      <TextField type="date" size="small" label={showMediaFilter ? 'Session date' : 'Last session date'}
        value={day} onChange={event => setDay(event.target.value)}
        slotProps={{ inputLabel: { shrink: true } }} sx={{ minWidth: { md: 148 }, ...fieldSx }} />
      {day && (
        <Button
          onClick={() => setDay('')}
          sx={{
            whiteSpace: 'nowrap',
            gridColumn: { xs: '1 / -1', md: 'auto' },
            justifySelf: { xs: 'start', md: 'auto' },
            px: 1,
            py: 0.5,
          }}
        >
          Clear date
        </Button>
      )}
      {showBoothTypeFilter ? (
        <TextField
          select
          size="small"
          label="Booth type"
          value={boothType}
          onChange={(event) => onBoothTypeChange(event.target.value)}
          sx={{ minWidth: { md: 148 }, ...fieldSx }}
        >
          {BOOTH_TYPE_FILTERS.map((option) => (
            <MenuItem key={option.value} value={option.value}>
              {option.label}
            </MenuItem>
          ))}
        </TextField>
      ) : null}
      {showMediaFilter ? (
        <TextField
          select
          size="small"
          label="Filter"
          value={filter}
          onChange={(event) => onFilterChange(event.target.value)}
          sx={{
            minWidth: { md: 120 },
            gridColumn: { xs: filterCount % 2 === 1 ? '1 / -1' : 'auto', md: 'auto' },
            ...fieldSx,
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

export function GalleryFrame({
  path = [],
  title,
  countLabel,
  allSessions,
  onAllSessionsChange,
  loading,
  error,
  showFilters,
  day,
  setDay,
  mediaFilter,
  onMediaFilterChange,
  boothType,
  onBoothTypeChange,
  showMediaFilter,
  showBoothTypeFilter,
  query,
  onQueryChange,
  searchPlaceholder,
  children,
}) {
  return (
    <Box sx={pageSx}>
      <Box>
        <Breadcrumbs
          aria-label="Gallery path"
          sx={{
            mb: 0.5,
            maxWidth: '100%',
            '& .MuiBreadcrumbs-ol': { flexWrap: 'wrap', rowGap: 0.25 },
            '& .MuiBreadcrumbs-separator': { mx: 0.75 },
          }}
        >
          {path.map((item, index) => {
            const last = index === path.length - 1;
            if (last || !item.onClick) {
              return (
                <Typography key={item.label} color="text.primary" sx={{ fontSize: { xs: '0.82rem', sm: '0.92rem' }, fontWeight: last ? 700 : 500 }}>
                  {item.label}
                </Typography>
              );
            }
            return (
              <Link
                key={item.label}
                component="button"
                underline="hover"
                color="text.secondary"
                onClick={item.onClick}
                sx={{ fontSize: { xs: '0.82rem', sm: '0.92rem' }, border: 0, bgcolor: 'transparent', cursor: 'pointer', p: 0 }}
              >
                {item.label}
              </Link>
            );
          })}
        </Breadcrumbs>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', md: 'minmax(0, max-content) minmax(0, 1fr) auto' },
            alignItems: 'center',
            columnGap: 1,
            rowGap: 1,
          }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Typography
              variant="h5"
              component="h1"
              sx={{ fontSize: { xs: '1.15rem', sm: '1.35rem' }, lineHeight: 1.2 }}
              noWrap
            >
              {title}
            </Typography>
            {!loading && !error && countLabel ? (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.15, fontSize: { xs: '0.8rem', sm: '0.9rem' } }} noWrap>
                {countLabel}
              </Typography>
            ) : null}
          </Box>
          {showFilters ? (
            <Box sx={{ gridColumn: { xs: '1 / -1', md: 'auto' }, justifySelf: { md: 'end' }, width: { xs: '100%', md: 'auto' }, order: { xs: 3, md: 0 } }}>
              <GalleryFilters
                day={day}
                setDay={setDay}
                filter={mediaFilter}
                onFilterChange={onMediaFilterChange}
                boothType={boothType}
                onBoothTypeChange={onBoothTypeChange}
                showMediaFilter={showMediaFilter}
                showBoothTypeFilter={showBoothTypeFilter}
              />
            </Box>
          ) : (
            <Box sx={{ display: { xs: 'none', md: 'block' } }} />
          )}
          <FormControlLabel
            sx={{
              mr: 0,
              justifySelf: 'end',
              '& .MuiFormControlLabel-label': { fontSize: { xs: '0.8rem', sm: '0.92rem' } },
            }}
            label="All sessions"
            labelPlacement="start"
            control={<Switch size="small" checked={allSessions} onChange={(_, checked) => onAllSessionsChange(checked)} />}
          />
        </Box>
      </Box>
      {showFilters ? (
        <GalleryToolbar
          query={query}
          onQueryChange={onQueryChange}
          searchPlaceholder={searchPlaceholder}
        />
      ) : null}
      {children}
    </Box>
  );
}
