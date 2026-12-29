import '@fontsource-variable/bricolage-grotesque/wght.css';
import './styles.css';
import './auth.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Admin } from './Admin';

const isAdmin = /^\/admin\/?$/.test(location.pathname);
if (isAdmin) document.title = 'Memeify — Admin';
createRoot(document.getElementById('root')!).render(isAdmin ? <Admin /> : <App />);
