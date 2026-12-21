import * as React from 'react';
import PropTypes from 'prop-types';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import MenuIcon from '@mui/icons-material/Menu';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Avatar from '@mui/material/Avatar';
import PhotoLibraryOutlinedIcon from '@mui/icons-material/PhotoLibraryOutlined';
import LogoutIcon from '@mui/icons-material/Logout';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { fetchCurrentUserProfile } from '../config/api';
import BrandLogo from './BrandLogo';
import LogoutConfirmDialog from './LogoutConfirmDialog';

const drawerWidth = 220;
const displayFont = '"Playfair Display", Georgia, serif';

function getDisplayName(profile, user) {
  const parts = [profile?.firstName, profile?.middleName, profile?.lastName]
    .map((part) => String(part || '').trim())
    .filter(Boolean);
  if (parts.length) return parts.join(' ');
  if (user?.displayName?.trim()) return user.displayName.trim();
  return 'Guest';
}

function getInitials(name) {
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

function formatRole(role) {
  if (!role) return 'User';
  return String(role)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function Dashboard({ window }) {
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [isClosing, setIsClosing] = React.useState(false);
  const [userRole, setUserRole] = React.useState('User');
  const [profile, setProfile] = React.useState(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = React.useState(false);
  const [signingOut, setSigningOut] = React.useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { signOut, currentUser, token } = useAuth();
  const displayName = getDisplayName(profile, currentUser);

  React.useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    if (!currentUser || !token) {
      setProfile(null);
      setUserRole('User');
      return undefined;
    }

    fetchCurrentUserProfile(token, controller.signal)
      .then((data) => {
        if (cancelled) return;
        setProfile(data);
        setUserRole(formatRole(data?.role || 'User'));
      })
      .catch((error) => {
        if (cancelled || error.name === 'AbortError') return;
        console.error('Failed to load user profile:', error);
        setProfile(null);
        setUserRole('User');
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentUser, token]);

  const navItems = [
    { label: 'Gallery', path: '/dashboard', icon: <PhotoLibraryOutlinedIcon fontSize="small" /> },
  ];

  const isGalleryActive =
    location.pathname === '/dashboard' || location.pathname.startsWith('/dashboard/gallery');

  const handleSignOutClick = () => {
    setLogoutConfirmOpen(true);
  };

  const handleSignOutCancel = () => {
    if (!signingOut) {
      setLogoutConfirmOpen(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
      setLogoutConfirmOpen(false);
      navigate('/');
    } catch (error) {
      console.error('Failed to sign out:', error);
    } finally {
      setSigningOut(false);
    }
  };

  const handleDrawerClose = () => {
    setIsClosing(true);
    setMobileOpen(false);
  };

  const handleDrawerTransitionEnd = () => {
    setIsClosing(false);
  };

  const handleDrawerToggle = () => {
    if (!isClosing) {
      setMobileOpen(!mobileOpen);
    }
  };

  const handleNavigation = (path) => {
    navigate(path);
    if (mobileOpen) {
      handleDrawerClose();
    }
  };

  const drawer = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Toolbar
        sx={{
          minHeight: { xs: 64, sm: 72 },
          px: 2,
        }}
      >
        <BrandLogo
          height={32}
          onClick={() => navigate('/dashboard')}
          sx={{ maxWidth: 168 }}
        />
      </Toolbar>
      <Divider />
      <List sx={{ px: 1, py: 1.25, flexGrow: 1 }}>
        {navItems.map((item) => {
          const selected = item.path === '/dashboard' ? isGalleryActive : location.pathname === item.path;

          return (
            <ListItem key={item.path} disablePadding sx={{ mb: 0.5 }}>
              <ListItemButton
                onClick={() => handleNavigation(item.path)}
                selected={selected}
                sx={{
                  borderRadius: 1.5,
                  minHeight: 40,
                  px: 1.25,
                  '&.Mui-selected': {
                    bgcolor: 'primary.main',
                    '&:hover': {
                      bgcolor: 'primary.dark',
                    },
                  },
                }}
              >
                <ListItemIcon
                  sx={{
                    minWidth: 32,
                    color: selected ? 'primary.contrastText' : 'inherit',
                  }}
                >
                  {item.icon}
                </ListItemIcon>
                <ListItemText
                  primary={item.label}
                  slotProps={{
                    primary: {
                      sx: {
                        fontSize: '0.95rem',
                        fontWeight: 600,
                        fontFamily: displayFont,
                      },
                    },
                  }}
                />
              </ListItemButton>
            </ListItem>
          );
        })}
      </List>

      <Box>
        <Divider />
        <Box sx={{ p: 1.5 }}>
          <Button
            fullWidth
            variant="contained"
            startIcon={<LogoutIcon fontSize="small" />}
            onClick={handleSignOutClick}
            size="small"
            sx={{
              color: '#3d2b1f',
              bgcolor: '#c9a227',
              backgroundImage: 'none',
              border: '1px solid #a68520',
              boxShadow: 'none',
              py: 0.85,
              fontSize: '0.9rem',
              fontWeight: 700,
              fontFamily: '"Source Sans 3", "Segoe UI", sans-serif',
              '&:hover': {
                bgcolor: '#dbb84d',
                backgroundImage: 'none',
                boxShadow: 'none',
              },
            }}
          >
            Sign Out
          </Button>
        </Box>
      </Box>
    </Box>
  );

  const container = window !== undefined ? () => window().document.body : undefined;

  return (
    <Box sx={{ display: 'flex', minHeight: '100dvh', bgcolor: 'background.default' }}>
      <AppBar
        position="fixed"
        sx={{
          width: { sm: `calc(100% - ${drawerWidth}px)` },
          ml: { sm: `${drawerWidth}px` },
        }}
        elevation={0}
      >
        <Toolbar sx={{ minHeight: { xs: 64, sm: 72 }, px: { xs: 1.5, sm: 2 } }}>
          <IconButton
            color="inherit"
            aria-label="open drawer"
            edge="start"
            onClick={handleDrawerToggle}
            sx={{ mr: 1, display: { sm: 'none' } }}
          >
            <MenuIcon />
          </IconButton>
          <BrandLogo
            height={28}
            sx={{ display: { xs: 'block', sm: 'none' }, mr: 1.25 }}
          />
          <Typography variant="h6" noWrap component="div" sx={{ fontWeight: 600, flexGrow: 1 }}>
            Gallery
          </Typography>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: { xs: 1, sm: 1.25 },
              minWidth: 0,
              ml: 1,
            }}
          >
            <Box sx={{ textAlign: 'right', minWidth: 0 }}>
              <Typography
                noWrap
                sx={{
                  color: '#fbf2de',
                  fontFamily: displayFont,
                  fontWeight: 600,
                  fontSize: { xs: '0.85rem', sm: '0.95rem' },
                  lineHeight: 1.2,
                  maxWidth: { xs: 96, sm: 180 },
                }}
              >
                {displayName}
              </Typography>
              <Typography
                noWrap
                sx={{
                  color: '#dbb84d',
                  fontSize: { xs: '0.72rem', sm: '0.8rem' },
                  lineHeight: 1.2,
                  maxWidth: { xs: 96, sm: 180 },
                }}
              >
                {userRole}
              </Typography>
            </Box>
            <Avatar
              src={currentUser?.photoURL || undefined}
              alt={displayName}
              sx={{
                width: 36,
                height: 36,
                bgcolor: '#c9a227',
                color: '#3d2b1f',
                fontFamily: displayFont,
                fontWeight: 700,
                fontSize: '0.9rem',
              }}
            >
              {getInitials(displayName)}
            </Avatar>
          </Box>
        </Toolbar>
      </AppBar>
      <Box
        component="nav"
        sx={{ width: { sm: drawerWidth }, flexShrink: { sm: 0 } }}
        aria-label="navigation menu"
      >
        <Drawer
          container={container}
          variant="temporary"
          open={mobileOpen}
          onTransitionEnd={handleDrawerTransitionEnd}
          onClose={handleDrawerClose}
          ModalProps={{
            keepMounted: true,
          }}
          sx={{
            display: { xs: 'block', sm: 'none' },
            '& .MuiDrawer-paper': { boxSizing: 'border-box', width: drawerWidth },
          }}
        >
          {drawer}
        </Drawer>
        <Drawer
          variant="permanent"
          sx={{
            display: { xs: 'none', sm: 'block' },
            '& .MuiDrawer-paper': { boxSizing: 'border-box', width: drawerWidth },
          }}
          open
        >
          {drawer}
        </Drawer>
      </Box>
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          minWidth: 0,
          px: { xs: 1.5, sm: 2, md: 2.5 },
          py: { xs: 1.5, sm: 2 },
          width: { sm: `calc(100% - ${drawerWidth}px)` },
        }}
      >
        <Toolbar sx={{ minHeight: { xs: 64, sm: 72 } }} />
        <Outlet />
      </Box>
      <LogoutConfirmDialog
        open={logoutConfirmOpen}
        onClose={handleSignOutCancel}
        onConfirm={handleSignOut}
        confirming={signingOut}
      />
    </Box>
  );
}

Dashboard.propTypes = {
  window: PropTypes.func,
};

export default Dashboard;
