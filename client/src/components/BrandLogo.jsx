import PropTypes from 'prop-types';
import Box from '@mui/material/Box';

function BrandLogo({ tone = 'light', height = 36, onClick, sx }) {
  return (
    <Box
      component="img"
      src={tone === 'dark' ? '/Logo-dark.svg' : '/Logo.svg'}
      alt="Nostalgia Photobooth"
      onClick={onClick}
      sx={{
        display: 'block',
        height,
        width: 'auto',
        maxWidth: '100%',
        cursor: onClick ? 'pointer' : 'default',
        ...sx,
      }}
    />
  );
}

BrandLogo.propTypes = {
  tone: PropTypes.oneOf(['light', 'dark']),
  height: PropTypes.oneOfType([PropTypes.number, PropTypes.object]),
  onClick: PropTypes.func,
  sx: PropTypes.object,
};

export default BrandLogo;
