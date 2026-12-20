# Authentication System Guide

## Overview
The application uses Firebase Authentication with token management and password reset functionality.

## Features Implemented

### 1. **Token Management** (`AuthContext.jsx`)
- Automatic token generation on login
- Token stored in localStorage for persistence
- Auto-refresh every 50 minutes (tokens expire after 60 minutes)
- Token cleared on logout

### 2. **Forgot Password** (`ForgotPassword.jsx`)
- Password reset via email
- Firebase `sendPasswordResetEmail` integration
- Success/error feedback
- Formik + Yup validation

### 3. **Sign Out Functionality**
- Sign out button in dashboard sidebar
- Clears token and redirects to landing page
- Displays user email in sidebar

## File Structure

```
src/
├── contexts/
│   └── AuthContext.jsx        # Auth state & token management
├── pages/
│   ├── Login.jsx              # Login with "Forgot Password" link
│   ├── Signup.jsx             # User registration
│   └── ForgotPassword.jsx     # Password reset page
├── components/
│   └── Dashboard.jsx          # Shows user info & sign out
└── utils/
    └── validation.js          # Yup schemas including forgot password
```

## Using the Auth Context

### Import the hook
```jsx
import { useAuth } from '../contexts/AuthContext';
```

### Available properties
```jsx
const { 
  currentUser,    // Firebase user object
  token,          // JWT token
  loading,        // Auth loading state
  signOut,        // Sign out function
  refreshToken,   // Manual token refresh
  getUserToken    // Get current token
} = useAuth();
```

### Example: Protected component
```jsx
import { useAuth } from '../contexts/AuthContext';
import { Navigate } from 'react-router-dom';

function ProtectedComponent() {
  const { currentUser, loading } = useAuth();

  if (loading) return <div>Loading...</div>;
  if (!currentUser) return <Navigate to="/login" />;

  return <div>Protected content</div>;
}
```

### Example: API call with token
```jsx
import { useAuth } from '../contexts/AuthContext';

function MyComponent() {
  const { token } = useAuth();

  const fetchData = async () => {
    const response = await fetch('/api/data', {
      headers: {
        'Authorization': `Bearer ${token}`,
      },
    });
    return response.json();
  };

  // ...
}
```

## Routes

### Public Routes
- `/` - Landing page
- `/login` - Login page (with "Forgot Password" link)
- `/signup` - Signup page
- `/forgot-password` - Password reset page

### Protected Routes (requires authentication)
- `/dashboard` - Dashboard home
- `/dashboard/about` - About page
- `/dashboard/contact` - Contact page

## Password Reset Flow

1. User clicks "Forgot password?" on login page
2. User enters email address
3. Firebase sends password reset email
4. User clicks link in email
5. User sets new password on Firebase-hosted page
6. User returns to app and logs in with new password

## Token Management

### Automatic Features
- Token generated on login
- Stored in localStorage
- Auto-refresh every 50 minutes
- Cleared on logout

### Manual Token Refresh
```jsx
const { refreshToken } = useAuth();

// Force token refresh
const newToken = await refreshToken();
```

## Security Notes

1. **Token Storage**: Tokens are stored in localStorage for persistence across page refreshes
2. **Token Expiration**: Firebase tokens expire after 1 hour, auto-refresh happens at 50 minutes
3. **Password Reset**: Uses Firebase's secure password reset flow
4. **Email Verification**: Can be enabled in Firebase Console if needed

## Environment Setup

Make sure your `.env` file has Firebase configuration:
```env
FIREBASE_API_KEY=your_api_key
FIREBASE_AUTH_DOMAIN=your_auth_domain
FIREBASE_PROJECT_ID=your_project_id
```

## Common Issues

### Token not refreshing
- Check console for errors
- Ensure Firebase config is correct
- Verify network connection

### Password reset email not received
- Check spam folder
- Verify email is registered in Firebase
- Check Firebase Console for authorized domains

### Sign out not working
- Clear browser cache and localStorage
- Check Firebase connection
- Verify auth context is properly wrapped

## Future Enhancements

Potential additions:
- Email verification on signup
- Social authentication (Google, Facebook)
- Multi-factor authentication
- Protected route wrapper component
- Session timeout warnings
- Remember me functionality
