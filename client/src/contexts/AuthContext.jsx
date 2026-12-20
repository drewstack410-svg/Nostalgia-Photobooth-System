import { createContext, useContext, useState, useEffect } from 'react';
import { 
  onAuthStateChanged, 
  signOut as firebaseSignOut,
  getIdToken 
} from 'firebase/auth';
import { auth } from '../config/firebase';
import PropTypes from 'prop-types';

const AuthContext = createContext({});

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const [currentUser, setCurrentUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(Boolean(auth));

  // Get user token
  const getUserToken = async (user) => {
    if (user) {
      try {
        const idToken = await getIdToken(user);
        setToken(idToken);
        // Store token in localStorage for persistence
        localStorage.setItem('authToken', idToken);
        return idToken;
      } catch (error) {
        console.error('Error getting token:', error);
        return null;
      }
    }
    return null;
  };

  // Refresh token
  const refreshToken = async () => {
    if (auth.currentUser) {
      try {
        const idToken = await getIdToken(auth.currentUser, true); // Force refresh
        setToken(idToken);
        localStorage.setItem('authToken', idToken);
        return idToken;
      } catch (error) {
        console.error('Error refreshing token:', error);
        return null;
      }
    }
    return null;
  };

  // Sign out
  const signOut = async () => {
    try {
      if (!auth) return;
      await firebaseSignOut(auth);
      setToken(null);
      localStorage.removeItem('authToken');
    } catch (error) {
      console.error('Error signing out:', error);
      throw error;
    }
  };

  useEffect(() => {
    if (!auth) return undefined;

    // Listen for auth state changes
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setCurrentUser(user);
      
      if (user) {
        // Get and store token when user signs in
        await getUserToken(user);
      } else {
        // Clear token when user signs out
        setToken(null);
        localStorage.removeItem('authToken');
      }
      
      setLoading(false);
    });

    // Cleanup subscription
    return unsubscribe;
  }, []);

  // Refresh token every 50 minutes (Firebase tokens expire after 1 hour)
  useEffect(() => {
    if (currentUser) {
      const interval = setInterval(() => {
        refreshToken();
      }, 50 * 60 * 1000); // 50 minutes

      return () => clearInterval(interval);
    }
  }, [currentUser]);

  const value = {
    currentUser,
    token,
    loading,
    signOut,
    refreshToken,
    getUserToken,
  };

  return (
    <AuthContext.Provider value={value}>
      {!loading && children}
    </AuthContext.Provider>
  );
};

AuthProvider.propTypes = {
  children: PropTypes.node.isRequired,
};
