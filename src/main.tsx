import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import './styles.css';
import App from './App';
import { MobileRemoteApp } from './components/MobileRemoteApp';
import { installRemoteBrowserTransport, isRemoteBrowserMode } from './remote/webTransport';

// When opened from a phone or remote browser over Cloudflare Tunnel / LAN,
// install the WebSocket + REST TermDeskAPI polyfill before mounting React.
installRemoteBrowserTransport();

const RootEntry: React.FC = () => {
  const isRemote = isRemoteBrowserMode();
  const [preferMobile, setPreferMobile] = useState<boolean>(
    () => isRemote && window.innerWidth <= 900
  );

  useEffect(() => {
    if (!isRemote) return;
    const onResize = () => {
      if (window.innerWidth <= 760) setPreferMobile(true);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isRemote]);

  if (isRemote && preferMobile) {
    return <MobileRemoteApp onSwitchToDesktop={() => setPreferMobile(false)} />;
  }
  return <App />;
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootEntry />
  </React.StrictMode>
);
