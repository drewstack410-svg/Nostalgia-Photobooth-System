import { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Card, CardActionArea, CardContent, Typography } from '@mui/material';
import PhotoCameraOutlinedIcon from '@mui/icons-material/PhotoCameraOutlined';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { fetchGalleryBooths } from '../config/api';
import {
  BoothThumbnail,
  EmptyState,
  GalleryFrame,
  GallerySkeletons,
  PAGE_SIZE,
  cardBodySx,
  cardMetaSx,
  cardSx,
  cardTitleSx,
  formatShortDate,
  galleryCache,
  gridSx,
  tileSx,
  matchesDate,
  useNearEnd,
} from './gallery/shared';

function Gallery() {
  const { token, currentUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const legacyBoothId = String(searchParams.get('booth') || '').trim();
  const legacyEventId = String(searchParams.get('event') || '').trim();
  const legacyAll = searchParams.get('view') === 'all';
  const [booths, setBooths] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [day, setDay] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => { galleryCache.clear(); }, [token]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    if (!currentUser || !token) {
      setBooths([]);
      setLoading(false);
      setError('Sign in to view photobooths.');
      return undefined;
    }

    setLoading(true);
    setError('');
    fetchGalleryBooths(token, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      .then((result) => {
        if (cancelled) return;
        for (const booth of result) {
          const prior = galleryCache.get(booth.id);
          if (!prior || prior.booth?.lastSessionAt !== booth.lastSessionAt) {
            galleryCache.set(booth.id, { booth, events: prior?.events || [], sessions: booth.recent || [] });
          }
        }
        setBooths(result);
      })
      .catch((err) => {
        if (cancelled || err.name === 'AbortError') return;
        setBooths([]);
        setError(err.message || 'Failed to load photobooths.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentUser, token]);

  const filteredBooths = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return booths.filter((booth) => matchesDate(booth.lastSessionAt, day) &&
      (booth.name || 'Unnamed booth').toLowerCase().includes(needle));
  }, [booths, query, day]);

  const visibleBooths = filteredBooths.slice(0, visibleCount);
  const canRevealMore = visibleCount < filteredBooths.length;
  const revealMore = useCallback(() => {
    setVisibleCount((count) => count + PAGE_SIZE);
  }, []);
  const sentinelRef = useNearEnd(canRevealMore && !loading, revealMore);

  useEffect(() => {
    if (!canRevealMore || loading) return;
    const node = sentinelRef.current;
    if (node && node.getBoundingClientRect().top < window.innerHeight + 240) revealMore();
  }, [canRevealMore, loading, revealMore, sentinelRef, visibleBooths.length]);

  if (legacyAll) return <Navigate to="/dashboard/gallery/sessions" replace />;
  if (legacyBoothId && legacyEventId) {
    return <Navigate to={`/dashboard/gallery/${encodeURIComponent(legacyBoothId)}/events/${encodeURIComponent(legacyEventId)}`} replace />;
  }
  if (legacyBoothId) return <Navigate to={`/dashboard/gallery/${encodeURIComponent(legacyBoothId)}`} replace />;

  const countLabel = day || query.trim()
    ? `${filteredBooths.length} of ${booths.length} photobooth${booths.length === 1 ? '' : 's'}`
    : `${booths.length} photobooth${booths.length === 1 ? '' : 's'}`;

  return (
    <GalleryFrame
      path={[{ label: 'Gallery' }]}
      title="Gallery"
      countLabel={countLabel}
      allSessions={false}
      onAllSessionsChange={(checked) => { if (checked) navigate('/dashboard/gallery/sessions'); }}
      loading={loading}
      error={error}
      showFilters={!loading && !error && booths.length > 0}
      day={day}
      setDay={(value) => {
        setDay(value);
        setVisibleCount(PAGE_SIZE);
      }}
      query={query}
      onQueryChange={(value) => {
        setQuery(value);
        setVisibleCount(PAGE_SIZE);
      }}
      searchPlaceholder="Search photobooths"
    >
      {loading ? (
        <Box sx={gridSx} role="status" aria-label="Loading gallery">
          <GallerySkeletons />
        </Box>
      ) : error ? (
        <EmptyState
          title="Could not load photobooths"
          detail={error}
          icon={<PhotoCameraOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
        />
      ) : booths.length === 0 ? (
        <EmptyState
          title="No photobooths yet"
          detail="Photobooths appear here after a desktop booth registers."
          icon={<PhotoCameraOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
        />
      ) : filteredBooths.length === 0 ? (
        <EmptyState
          title="No matching photobooths"
          detail="Try another search."
          icon={<PhotoCameraOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
        />
      ) : (
        <Box sx={gridSx}>
          {visibleBooths.map((booth) => (
            <Card
              key={booth.id}
              elevation={0}
              sx={cardSx}
            >
              <CardActionArea onClick={() => navigate(`/dashboard/gallery/${encodeURIComponent(booth.id)}`)}>
                <Box sx={tileSx}>
                  <BoothThumbnail images={booth.thumbnails} />
                </Box>
                <CardContent sx={cardBodySx}>
                  <Typography variant="subtitle2" sx={cardTitleSx} noWrap>
                    {booth.name || 'Unnamed booth'}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={cardMetaSx} noWrap>
                    {[
                      `${booth.eventCount || 0} event${(booth.eventCount || 0) === 1 ? '' : 's'}`,
                      `${booth.sessionCount || 0} session${(booth.sessionCount || 0) === 1 ? '' : 's'}`,
                      formatShortDate(booth.lastSessionAt),
                    ].filter(Boolean).join(' · ')}
                  </Typography>
                </CardContent>
              </CardActionArea>
            </Card>
          ))}
          {canRevealMore ? <Box ref={sentinelRef} sx={{ gridColumn: '1 / -1', height: 8 }} /> : null}
        </Box>
      )}
    </GalleryFrame>
  );
}

export default Gallery;
