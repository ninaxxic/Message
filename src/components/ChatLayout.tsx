import React, { useState, useEffect } from 'react';
import Sidebar from './Sidebar';
import ChatArea from './ChatArea';
import CallModal from './CallModal';
import { User } from '../types';
import { useAuth } from '../contexts/AuthContext';
import { getUser } from '../lib/api';
import { useRealtime } from '../contexts/RealtimeContext';

export default function ChatLayout() {
  const { user: currentUser } = useAuth();
  const { subscribe } = useRealtime();
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [incomingCall, setIncomingCall] = useState<any>(null);
  const [callerUser, setCallerUser] = useState<User | null>(null);

  useEffect(() => {
    if (!currentUser) return;

    return subscribe(async (event) => {
      if (event.type === 'call:offer' && event.targetUserId === currentUser.uid) {
        try {
          const result = await getUser(event.senderId);
          setCallerUser(result.user);
          setIncomingCall(event);
        } catch (error) {
          console.error('Error loading caller:', error);
        }
      }
      if (event.type === 'call:hangup' && event.targetUserId === currentUser.uid) {
        setIncomingCall(null);
        setCallerUser(null);
      }
    });
  }, [currentUser, subscribe]);

  return (
    <div className="flex h-screen bg-gray-100 overflow-hidden">
      <Sidebar selectedUser={selectedUser} onSelectUser={setSelectedUser} />
      {selectedUser ? (
        <ChatArea selectedUser={selectedUser} onBack={() => setSelectedUser(null)} />
      ) : (
        <div className="hidden md:flex flex-1 flex-col items-center justify-center bg-[#a9c0a6] bg-opacity-20">
          <div className="text-center">
            <h2 className="text-2xl font-semibold text-gray-700 mb-2">Welcome to Messenger</h2>
            <p className="text-gray-500">Select a chat to start messaging</p>
          </div>
        </div>
      )}

      {incomingCall && callerUser && currentUser && (
        <CallModal
          isOpen={true}
          onClose={() => setIncomingCall(null)}
          targetUser={callerUser}
          currentUser={currentUser}
          callType={incomingCall.callType}
          chatId={incomingCall.chatId}
          initialSignal={incomingCall}
        />
      )}
    </div>
  );
}
