import { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Card, CardActionArea, CardContent, Typography } from '@mui/material';
import PhotoLibraryOutlinedIcon from '@mui/icons-material/PhotoLibraryOutlined';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { fetchBoothEvents } from '../config/api';
import {
  BoothThumbnail,
  EmptyState,
  GalleryFrame,
  GallerySkeletons,
  PAGE_SIZE,
  boothModeLabel,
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

function Events() {
  const { token, currentUser } = useAuth();
  const navigate = useNavigate();
  const { boothId } = useParams();
  const selectedBoothId = String(boothId || '').trim();
  const [events, setEvents] = useState([]);
  const [selectedBooth, setSelectedBooth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [day, setDay] = useState('');
  const [boothTypeFilter, setBoothTypeFilter] = useState('all');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    setQuery('');
    setDay('');
    setBoothTypeFilter('all');
    setVisibleCount(PAGE_SIZE);
  }, [selectedBoothId]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    if (!currentUser || !token) {
      setEvents([]);
      setSelectedBooth(null);
      setLoading(false);
      setError('Sign in to view photobooths.');
      return undefined;
    }

    const cached = galleryCache.get(selectedBoothId);
    const cachedEvents = Array.isArray(cached?.events) ? cached.events : [];
    setEvents(cachedEvents);
    setSelectedBooth(cached?.booth || null);
    setLoading(cachedEvents.length === 0);
    setError('');

    fetchBoothEvents(token, selectedBoothId, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      .then((result) => {
        if (cancelled) return;
        galleryCache.set(selectedBoothId, result);
        setSelectedBooth(result.booth);
        setEvents(result.events);
      })
      .catch((err) => {
        if (cancelled || err.name === 'AbortError') return;
        if (cachedEvents.length) {
          console.warn('Gallery refresh incomplete:', err.message);
          return;
        }
        setEvents([]);
        setError(err.message || 'Failed to load events.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentUser, token, selectedBoothId]);

  const filteredEvents = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return events.filter((event) => matchesDate(event.lastSessionAt || (event.date ? `${event.date}T12:00:00` : ''), day) &&
      (boothTypeFilter === 'all' || String(event.mode || '').toLowerCase() === boothTypeFilter) &&
      [event.name, event.description, event.date, boothModeLabel(event.mode)].filter(Boolean).join(' ').toLowerCase().includes(needle));
  }, [events, query, day, boothTypeFilter]);

  const visibleEvents = filteredEvents.slice(0, visibleCount);
  const canRevealMore = visibleCount < filteredEvents.length;
  const revealMore = useCallback(() => {
    setVisibleCount((count) => count + PAGE_SIZE);
  }, []);
  const sentinelRef = useNearEnd(canRevealMore && !loading, revealMore);

  useEffect(() => {
    if (!canRevealMore || loading) return;
    const node = sentinelRef.current;
    if (node && node.getBoundingClientRect().top < window.innerHeight + 240) revealMore();
  }, [canRevealMore, loading, revealMore, sentinelRef, visibleEvents.length]);

  const countLabel = day || query.trim() || boothTypeFilter !== 'all'
    ? `${filteredEvents.length} of ${events.length} event${events.length === 1 ? '' : 's'}`
    : `${events.length} event${events.length === 1 ? '' : 's'}`;

  return (
    <GalleryFrame
      path={[
        { label: 'Gallery', onClick: () => navigate('/dashboard/gallery') },
        { label: selectedBooth?.name || 'Booth' },
      ]}
      title={selectedBooth?.name || 'Events'}
      countLabel={countLabel}
      allSessions={false}
      onAllSessionsChange={(checked) => { if (checked) navigate('/dashboard/gallery/sessions'); }}
      loading={loading}
      error={error}
      showFilters={!loading && !error && events.length > 0}
      day={day}
      setDay={(value) => {
        setDay(value);
        setVisibleCount(PAGE_SIZE);
      }}
      boothType={boothTypeFilter}
      onBoothTypeChange={(value) => {
        setBoothTypeFilter(value);
        setVisibleCount(PAGE_SIZE);
      }}
      showBoothTypeFilter
      query={query}
      onQueryChange={(value) => {
        setQuery(value);
        setVisibleCount(PAGE_SIZE);
      }}
      searchPlaceholder="Search events"
    >
      {loading ? (
        <Box sx={gridSx} role="status" aria-label="Loading gallery">
          <GallerySkeletons />
        </Box>
      ) : error ? (
        <EmptyState
          title="Could not load events"
          detail={error}
          icon={<PhotoLibraryOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
        />
      ) : events.length === 0 ? (
        <EmptyState
          title="No events yet"
          detail="Events from this photobooth will show here."
          icon={<PhotoLibraryOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
        />
      ) : filteredEvents.length === 0 ? (
        <EmptyState
          title="No matching events"
          detail="Try another search."
          icon={<PhotoLibraryOutlinedIcon sx={{ fontSize: { xs: 36, sm: 44 }, color: 'primary.main', mb: 1.25 }} />}
        />
      ) : (
        <Box sx={gridSx}>
          {visibleEvents.map((event) => (
            <Card
              key={event.id}
              elevation={0}
              sx={cardSx}
            >
              <CardActionArea onClick={() => navigate(`/dashboard/gallery/${encodeURIComponent(selectedBoothId)}/events/${encodeURIComponent(event.id)}`)}>
                <Box sx={tileSx}>
                  <BoothThumbnail images={event.thumbnails} />
                </Box>
                <CardContent sx={cardBodySx}>
                  <Typography variant="subtitle2" sx={cardTitleSx} noWrap>
                    {event.name || 'Untitled event'}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={cardMetaSx} noWrap>
                    {[
                      boothModeLabel(event.mode),
                      `${event.sessionCount || 0} session${(event.sessionCount || 0) === 1 ? '' : 's'}`,
                      formatShortDate(event.lastSessionAt) || event.date,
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

export default Events;
