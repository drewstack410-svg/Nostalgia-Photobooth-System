import { createTheme } from '@mui/material/styles';

const cream = '#fbf2de';
const creamDark = '#bfb49d';
const brownDark = '#3d2b1f';
const brown = '#5c4033';
const brownLight = '#8b7355';
const gold = '#c9a227';
const goldLight = '#dbb84d';
const wood = '#4a3728';
const woodDark = '#2d1f14';

const theme = createTheme({
  palette: {
    mode: 'light',
    primary: {
      main: gold,
      light: goldLight,
      dark: '#a68520',
      contrastText: brownDark,
    },
    secondary: {
      main: brown,
      light: brownLight,
      dark: brownDark,
      contrastText: cream,
    },
    background: {
      default: cream,
      paper: '#fff8ea',
    },
    text: {
      primary: brownDark,
      secondary: brown,
    },
    error: {
      main: '#9b3a2f',
    },
    warning: {
      main: '#a68520',
    },
    info: {
      main: brownLight,
    },
    success: {
      main: '#4f6b3a',
    },
    divider: creamDark,
  },
  typography: {
    fontFamily: '"Source Sans 3", "Segoe UI", sans-serif',
    h1: {
      fontFamily: '"Playfair Display", Georgia, serif',
      fontWeight: 700,
      fontSize: '2.5rem',
      letterSpacing: '0.01em',
    },
    h2: {
      fontFamily: '"Playfair Display", Georgia, serif',
      fontWeight: 700,
      fontSize: '2rem',
    },
    h3: {
      fontFamily: '"Playfair Display", Georgia, serif',
      fontWeight: 600,
      fontSize: '1.75rem',
    },
    h4: {
      fontFamily: '"Playfair Display", Georgia, serif',
      fontWeight: 600,
      fontSize: '1.5rem',
    },
    h5: {
      fontFamily: '"Playfair Display", Georgia, serif',
      fontWeight: 600,
      fontSize: '1.25rem',
    },
    h6: {
      fontFamily: '"Playfair Display", Georgia, serif',
      fontWeight: 600,
      fontSize: '1.1rem',
    },
    button: {
      fontFamily: '"Source Sans 3", "Segoe UI", sans-serif',
      textTransform: 'none',
      fontWeight: 600,
      letterSpacing: '0.02em',
    },
    body1: {
      fontSize: '1.15rem',
    },
    body2: {
      fontSize: '1.05rem',
    },
  },
  shape: {
    borderRadius: 8,
  },
  shadows: [
    'none',
    '0 4px 20px rgba(61, 43, 31, 0.15)',
    '0 8px 30px rgba(61, 43, 31, 0.2)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 4px 20px rgba(61, 43, 31, 0.15)',
    '0 8px 30px rgba(61, 43, 31, 0.2)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 4px 20px rgba(61, 43, 31, 0.15)',
    '0 8px 30px rgba(61, 43, 31, 0.2)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 4px 20px rgba(61, 43, 31, 0.15)',
    '0 8px 30px rgba(61, 43, 31, 0.2)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 4px 20px rgba(61, 43, 31, 0.15)',
    '0 8px 30px rgba(61, 43, 31, 0.2)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
    '0 10px 40px rgba(61, 43, 31, 0.3)',
  ],
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          backgroundColor: cream,
          color: brownDark,
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        root: {
          borderRadius: 8,
          padding: '10px 20px',
          boxShadow: 'none',
        },
        contained: {
          background: 'linear-gradient(180deg, #e8c872 0%, #c9a227 50%, #a68520 100%)',
          color: brownDark,
          border: `3px solid ${brown}`,
          boxShadow: `0 4px 0 ${brown}, 0 6px 20px rgba(61, 43, 31, 0.3)`,
          '&:hover': {
            background: 'linear-gradient(180deg, #f0d48a 0%, #dbb84d 50%, #c9a227 100%)',
            boxShadow: `0 4px 0 ${brown}, 0 6px 20px rgba(61, 43, 31, 0.3)`,
          },
        },
        outlined: {
          borderColor: brownLight,
          color: brownDark,
          background: `linear-gradient(180deg, ${cream} 0%, ${creamDark} 100%)`,
          '&:hover': {
            borderColor: brown,
            background: cream,
          },
        },
      },
    },
    MuiCard: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
          borderRadius: 12,
          border: `1px solid ${creamDark}`,
        },
      },
    },
    MuiPaper: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
          border: `1px solid ${creamDark}`,
        },
      },
    },
    MuiAppBar: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
          backgroundColor: wood,
          color: cream,
          borderBottom: `3px solid ${woodDark}`,
        },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        paper: {
          backgroundColor: woodDark,
          color: cream,
          borderRight: `3px solid ${wood}`,
        },
      },
    },
    MuiListItemButton: {
      styleOverrides: {
        root: {
          '&.Mui-selected': {
            backgroundColor: gold,
            color: brownDark,
            '&:hover': {
              backgroundColor: goldLight,
            },
          },
        },
      },
    },
    MuiDivider: {
      styleOverrides: {
        root: {
          borderColor: 'rgba(191, 180, 157, 0.45)',
        },
      },
    },
    MuiTextField: {
      styleOverrides: {
        root: {
          '& .MuiOutlinedInput-root': {
            backgroundColor: '#fff8ea',
            '& fieldset': {
              borderColor: brownLight,
            },
            '&:hover fieldset': {
              borderColor: brown,
            },
            '&.Mui-focused fieldset': {
              borderColor: gold,
            },
          },
        },
      },
    },
    MuiLink: {
      styleOverrides: {
        root: {
          color: brown,
        },
      },
    },
  },
});

export default theme;
