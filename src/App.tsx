/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AuthProvider, useAuth } from './contexts/AuthContext';
import { RealtimeProvider } from './contexts/RealtimeContext';
import Login from './components/Login';
import ChatLayout from './components/ChatLayout';

function AppContent() {
  const { user } = useAuth();
  return user ? (
    <RealtimeProvider>
      <ChatLayout />
    </RealtimeProvider>
  ) : (
    <Login />
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
