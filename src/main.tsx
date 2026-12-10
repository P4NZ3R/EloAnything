import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { api } from './lib/api';
import { setCategories } from './lib/categories';
import './styles.css';

// Categories come from the database (one small request), so they can change without a deploy.
// If the request fails, the bundled list in categories.ts is used.
api
  .listCategories()
  .then(setCategories, () => {})
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </StrictMode>,
    );
  });
