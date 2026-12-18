import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import {
  createMemoryRouter,
  RouterProvider,
  Routes,
  Route,
  Link,
  useNavigate,
} from 'react-router-dom';
// @ts-expect-error plain JS hook
import { useUnsavedChangesBlocker } from '../useUnsavedChangesBlocker';

// jsdom's AbortSignal is not undici's, so react-router's internal
// `new Request(url, { signal })` throws under vitest. Routes here have no
// loaders/actions, so a minimal Request stand-in is enough.
class TestRequest {
  url: string;
  signal?: AbortSignal;
  method: string;
  constructor(input: string | URL, init: { signal?: AbortSignal; method?: string } = {}) {
    this.url = String(input);
    this.signal = init.signal ?? undefined;
    this.method = init.method ?? 'GET';
  }
}
globalThis.Request = TestRequest as unknown as typeof Request;

function Editor({ dirty: initialDirty, confirmLeave }: { dirty: boolean; confirmLeave: (m: string) => boolean }) {
  const [dirty, setDirty] = useState(initialDirty);
  useUnsavedChangesBlocker(dirty, confirmLeave);
  const navigate = useNavigate();
  return (
    <div>
      <p>Editor</p>
      <Link to="/other">Go other</Link>
      <button onClick={() => navigate(-1)}>Back</button>
      <button onClick={() => navigate(1)}>Forward</button>
      <button onClick={() => setDirty(true)}>Make dirty</button>
    </div>
  );
}

// Mirrors main.jsx: data router with a single splat route, App owns <Routes>.
function renderApp(dirty: boolean, confirmLeave: (m: string) => boolean, entries = ['/start', '/editor'], index = 1) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <Routes>
            <Route path="/start" element={<p>Start <Link to="/editor">Edit</Link></p>} />
            <Route path="/editor" element={<Editor dirty={dirty} confirmLeave={confirmLeave} />} />
            <Route path="/other" element={<p>Other</p>} />
          </Routes>
        ),
      },
    ],
    { initialEntries: entries, initialIndex: index },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('useUnsavedChangesBlocker', () => {
  it('blocks link navigation when dirty and user cancels', async () => {
    const confirmLeave = vi.fn(() => false);
    renderApp(true, confirmLeave);
    await act(async () => { fireEvent.click(screen.getByText('Go other')); });
    expect(confirmLeave).toHaveBeenCalled();
    expect(screen.getByText('Editor')).toBeTruthy();
  });

  it('allows link navigation when dirty and user confirms', async () => {
    renderApp(true, () => true);
    await act(async () => { fireEvent.click(screen.getByText('Go other')); });
    expect(screen.getByText('Other')).toBeTruthy();
  });

  it('blocks browser back when dirty and user cancels', async () => {
    const confirmLeave = vi.fn(() => false);
    const router = renderApp(true, confirmLeave);
    await act(async () => { await router.navigate(-1); });
    expect(confirmLeave).toHaveBeenCalled();
    expect(screen.getByText('Editor')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/editor');
  });

  it('blocks browser forward when dirty and user cancels', async () => {
    const confirmLeave = vi.fn(() => false);
    const router = renderApp(true, confirmLeave, ['/editor', '/other'], 0);
    await act(async () => { await router.navigate(1); });
    expect(confirmLeave).toHaveBeenCalled();
    expect(screen.getByText('Editor')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/editor');
  });

  it('does not block when clean', async () => {
    const confirmLeave = vi.fn(() => false);
    renderApp(false, confirmLeave);
    await act(async () => { fireEvent.click(screen.getByText('Go other')); });
    expect(confirmLeave).not.toHaveBeenCalled();
    expect(screen.getByText('Other')).toBeTruthy();
  });
});
