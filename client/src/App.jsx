import { ErrorBoundary } from 'react-error-boundary';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import ErrorFallback from './components/ErrorFallback';
import Dashboard from './components/Dashboard';
import Gallery from './pages/Gallery';
import Events from './pages/Events';
import Sessions from './pages/Sessions';
import Landing from './pages/Landing';
import Login from './pages/Login';

function App() {
  return (
    <ErrorBoundary FallbackComponent={ErrorFallback}>
      <AuthProvider>
        <Router>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Navigate to="/login" replace />} />

            <Route path="/dashboard" element={<Dashboard />}>
              <Route index element={<Gallery />} />
              <Route path="gallery" element={<Gallery />} />
              <Route path="gallery/sessions" element={<Sessions />} />
              <Route path="gallery/:boothId" element={<Events />} />
              <Route path="gallery/:boothId/events/:eventId" element={<Sessions />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Route>
          </Routes>
        </Router>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
