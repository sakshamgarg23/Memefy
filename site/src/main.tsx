import '@fontsource-variable/bricolage-grotesque/wght.css';
import './styles.css';
import './auth.css';
import './skeleton.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Admin } from './Admin';

document.addEventListener('pointerdown', () => document.documentElement.setAttribute('data-pointer-focus', ''), { capture: true });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Tab') document.documentElement.removeAttribute('data-pointer-focus');
}, { capture: true });

const isAdmin = /^\/admin\/?$/.test(location.pathname);
if (isAdmin) document.title = 'Memeify — Admin';
createRoot(document.getElementById('root')!).render(<>
  <a className="skip-link" href="#feed">Skip to feed</a>
  {isAdmin ? <Admin /> : <App />}
</>);
