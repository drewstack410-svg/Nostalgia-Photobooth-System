import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Card, CardActionArea, CardContent, Typography, useMediaQuery, useTheme } from '@mui/material';
import PhotoLibraryOutlinedIcon from '@mui/icons-material/PhotoLibraryOutlined';
import PlayCircleOutlinedIcon from '@mui/icons-material/PlayCircleOutlined';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { fetchBoothSessions, fetchGallerySessions } from '../config/api';
import SessionDialog from '../components/SessionDialog';
import SessionQr from '../components/SessionQr';
import {
  EmptyState,
  GalleryFrame,
  GallerySkeletons,
  LoadingImage,
  PAGE_SIZE,
  boothModeLabel,
  cardMetaSx,
  cardSx,
  cardTitleSx,
  formatSessionCode,
  formatShortDate,
  galleryCache,
  gridSx,
  matchesDate,
  matchesMediaFilter,
  mediaSummary,
  sessionSearchText,
  sessionVideos,
  useNearEnd,
} from './gallery/shared';

function Sessions() {
  const { token, currentUser } = useAuth();
  const navigate = useNavigate();
  const { boothId, eventId } = useParams();
  const selectedBoothId = String(boothId || '').trim();
  const selectedEventId = String(eventId || '').trim();
  const allSessions = !selectedBoothId;
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down('sm'));
  const qrSize = compact ? 40 : 44;
  const [sessions, setSessions] = useState([]);
  const [selectedBooth, setSelectedBooth] = useState(null);
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [query, setQuery] = useState('');
  const [day, setDay] = useState('');
  const [mediaFilter, setMediaFilter] = useState('all');
  const [boothTypeFilter, setBoothTypeFilter] = useState('all');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [hasMorePages, setHasMorePages] = useState(false);
  const pageOffset = useRef(0);
  const paging = useRef(false);
  const loadAbort = useRef(null);

  useEffect(() => {
    setQuery('');
    setDay('');
    setMediaFilter('all');
    setBoothTypeFilter('all');
    setSelected(null);
    setVisibleCount(PAGE_SIZE);
  }, [selectedBoothId, selectedEventId, allSessions]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    if (!currentUser || !token) {
      setSessions([]);
      setSelectedBooth(null);
      setSelectedEvent(null);
      setLoading(false);
      setError('Sign in to view photobooths.');
      return undefined;
    }

    const cacheKey = `${selectedBoothId}:${selectedEventId}`;
    const cached = galleryCache.get(cacheKey);
    const cachedSessions = Array.isArray(cached?.sessions) ? cached.sessions : [];
    const ready = !allSessions && cachedSessions.length > 0;
    setLoading(!ready);
    setLoadingMore(false);
    setHasMorePages(false);
    pageOffset.current = 0;
    paging.current = false;
    loadAbort.current = controller;
    setError('');
    setSessions(ready ? cachedSessions : []);
    setSelectedBooth(cached?.booth || null);
    setSelectedEvent(cached?.event || null);
    let displayed = ready;
    const timed = (ms) => AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]);
    const load = allSessions
      ? fetchGallerySessions(token, timed(20000), { limit: PAGE_SIZE, offset: 0, preview: true }).then((page) => {
          if (cancelled) return;
          displayed = true;
          setSessions(page.sessions);
          pageOffset.current = page.nextOffset || page.sessions.length;
          setHasMorePages(page.nextOffset > 0);
          setLoading(false);
        })
      : fetchBoothSessions(token, selectedBoothId, timed(15000), true, selectedEventId).then((result) => {
          if (cancelled) return;
          const event = (galleryCache.get(selectedBoothId)?.events || [])
            .find((item) => item.id === selectedEventId) || { id: selectedEventId, name: selectedEventId };
          galleryCache.set(cacheKey, { ...result, event });
          setSelectedBooth(result.booth);
          setSelectedEvent(event);
          setSessions(result.sessions);
          setLoading(false);
          displayed = true;
        });

    load
      .catch((err) => {
        if (cancelled || err.name === 'AbortError') return;
        if (displayed) {
          console.warn('Gallery refresh incomplete:', err.message);
          return;
        }
        setSessions([]);
        setError(err.message || 'Failed to load sessions.');
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setLoadingMore(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentUser, token, selectedBoothId, selectedEventId, allSessions]);

  const filteredSessions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sessions.filter((session) => {
      if (!matchesDate(session.createdAt, day)) return false;
      if (!matchesMediaFilter(session, mediaFilter)) return false;
      if (boothTypeFilter !== 'all') {
        const mode = String(session.boothMode || selectedEvent?.mode || '').toLowerCase();
        if (mode !== boothTypeFilter) return false;
      }
      if (!needle) return true;
      return sessionSearchText(session).includes(needle);
    });
  }, [sessions, query, mediaFilter, boothTypeFilter, day, selectedEvent]);

  const visibleSessions = filteredSessions.slice(0, visibleCount);
  const filtering = Boolean(query.trim() || day || mediaFilter !== 'all' || boothTypeFilter !== 'all');
  const canRevealMore = visibleCount < filteredSessions.length || (allSessions && hasMorePages);

  const loadNextPage = useCallback(() => {
    if (!allSessions || !hasMorePages || paging.current || !token) return;
    const controller = loadAbort.current;
    const offset = pageOffset.current;
    paging.current = true;
    setLoadingMore(true);
    fetchGallerySessions(
      token,
      AbortSignal.any([controller?.signal, AbortSignal.timeout(20000)].filter(Boolean)),
      { limit: PAGE_SIZE, offset, preview: true },
    ).then((page) => {
      if (controller?.signal.aborted) return;
      setSessions((previous) => previous.concat(page.sessions));
      pageOffset.current = page.nextOffset ?? offset + page.sessions.length;
      setHasMorePages(page.nextOffset != null);
      setVisibleCount((count) => count + PAGE_SIZE);
    }).catch((err) => {
      if (err.name !== 'AbortError') console.warn('Gallery page incomplete:', err.message);
    }).finally(() => {
      paging.current = false;
      if (!controller?.signal.aborted) setLoadingMore(false);
    });
  }, [allSessions, hasMorePages, token]);

  const revealMore = useCallback(() => {
    if (visibleCount < filteredSessions.length) {
      setVisibleCount((count) => count + PAGE_SIZE);
      return;
    }
    loadNextPage();
  }, [visibleCount, filteredSessions.length, loadNextPage]);

  const sentinelRef = useNearEnd(canRevealMore && !loading && !loadingMore, revealMore);

  useEffect(() => {
    if (!allSessions || !filtering || !hasMorePages || loading || loadingMore) return;
    loadNextPage();
  }, [allSessions, filtering, hasMorePages, loading, loadingMore, loadNextPage]);

  useEffect(() => {
    if (!canRevealMore || loading || loadingMore) return;
    const node = sentinelRef.current;
    if (node && node.getBoundingClientRect().top < window.innerHeight + 240) revealMore();
  }, [canRevealMore, loading, loadingMore, revealMore, sentinelRef, visibleSessions.length]);

  const countLabel = day || query.trim() || mediaFilter !== 'all' || boothTypeFilter !== 'all'
    ? `${filteredSessions.length} of ${sessions.length}${hasMorePages ? '+' : ''} session${sessions.length === 1 ? '' : 's'}`
    : `${sessions.length}${hasMorePages ? '+' : ''} session${sessions.length === 1 && !hasMorePages ? '' : 's'}`;

  return (
    <>
      <GalleryFrame
        path={allSessions
          ? [
              { label: 'Gallery', onClick: () => navigate('/dashboard/gallery') },
              { label: 'All sessions' },
            ]
          : [
              { label: 'Gallery', onClick: () => navigate('/dashboard/gallery') },
              { label: selectedBooth?.name || 'Booth', onClick: () => navigate(`/dashboard/gallery/${encodeURIComponent(selectedBoothId)}`) },
              { label: selectedEvent?.name || 'Event' },
            ]}
        title={allSessions ? 'All sessions' : selectedEvent?.name || 'Sessions'}
        countLabel={[boothModeLabel(selectedEvent?.mode), countLabel].filter(Boolean).join(' · ')}
        allSessions={allSessions}
        onAllSessionsChange={(checked) => navigate(checked ? '/dashboard/gallery/sessions' : '/dashboard/gallery')}
        loading={loading}
        error={error}
        showFilters={!loading && !error && sessions.length > 0}
        day={day}
        setDay={(value) => {
          setDay(value);
          setVisibleCount(PAGE_SIZE);
        }}
        mediaFilter={mediaFilter}
        onMediaFilterChange={(value) => {
          setMediaFilter(value);
          setVisibleCount(PAGE_SIZE);
        }}
        boothType={boothTypeFilter}
        onBoothTypeChange={(value) => {
          setBoothTypeFilter(value);
          setVisibleCount(PAGE_SIZE);
        }}
        showMediaFilter
        showBoothTypeFilter
        query={query}
        onQueryChange={(value) => {
          setQuery(value);
          setVisibleCount(PAGE_SIZE);
        }}
        searchPlaceholder="Search sessions"
      >
        {loading ? (
          <Box sx={gridSx} role="status" aria-label="Loading gallery">
            <GallerySkeletons sessions />
          </Box>
        ) : error ? (
          <EmptyState
            title="Could not load sessions"
            detail={error}
            icon={<PhotoLibraryOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
          />
        ) : loadingMore && !filteredSessions.length ? (
          <Box sx={gridSx} role="status" aria-label="Loading sessions">
            <GallerySkeletons sessions count={4} />
          </Box>
        ) : sessions.length === 0 ? (
          <EmptyState
            title="No sessions yet"
            detail="Sessions will show here after they upload."
            icon={<PhotoLibraryOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
          />
        ) : filteredSessions.length === 0 ? (
          allSessions && (hasMorePages || loadingMore) ? (
            <Box sx={gridSx} role="status" aria-label="Loading sessions">
              <GallerySkeletons sessions count={4} />
            </Box>
          ) : (
            <EmptyState
              title="No matching sessions"
              detail="Try another search or filter."
              icon={<PhotoLibraryOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
            />
          )
        ) : (
          <Box sx={gridSx}>
            {visibleSessions.map((session) => (
              <Card
                key={session.code}
                elevation={0}
                sx={cardSx}
              >
                <CardActionArea onClick={() => setSelected(session)}>
                  <Box sx={{ position: 'relative', aspectRatio: '1 / 1', bgcolor: '#efe4cc' }}>
                    {session.coverUrl ? (
                      <LoadingImage
                        onError={event => { event.currentTarget.style.visibility = 'hidden'; }}
                        key={session.coverUrl}
                        image={session.coverUrl}
                        alt={formatSessionCode(session.code)}
                        sx={{ height: '100%', objectFit: 'cover', bgcolor: '#efe4cc' }}
                      />
                    ) : (
                      <Box
                        sx={{
                          height: '100%',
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
                </CardActionArea>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: { xs: 0.75, sm: 1 }, py: { xs: 0.6, sm: 0.75 } }}>
                  <CardActionArea onClick={() => setSelected(session)} sx={{ flex: 1, minWidth: 0, borderRadius: 1 }}>
                    <CardContent sx={{ p: 0, '&:last-child': { pb: 0 } }}>
                      <Typography
                        variant="subtitle2"
                        sx={{
                          ...cardTitleSx,
                          fontWeight: 800,
                          letterSpacing: '0.04em',
                          fontFamily: '"Source Sans 3", "Segoe UI", sans-serif',
                        }}
                        noWrap
                      >
                        {formatSessionCode(session.code)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary" sx={cardMetaSx} noWrap>
                        {[formatShortDate(session.createdAt), mediaSummary(session)].filter(Boolean).join(' · ')}
                      </Typography>
                      <Typography variant="body2" color="text.secondary" sx={cardMetaSx} noWrap>
                        {session.email || 'N/A'}
                      </Typography>
                    </CardContent>
                  </CardActionArea>
                  <SessionQr key={session.code} session={session} size={qrSize} queued />
                </Box>
              </Card>
            ))}
            {loadingMore && <GallerySkeletons sessions count={4} />}
            {(canRevealMore || loadingMore) ? <Box ref={sentinelRef} sx={{ gridColumn: '1 / -1', height: 8 }} /> : null}
          </Box>
        )}
      </GalleryFrame>
      <SessionDialog session={selected} onClose={() => setSelected(null)} />
    </>
  );
}

export default Sessions;
