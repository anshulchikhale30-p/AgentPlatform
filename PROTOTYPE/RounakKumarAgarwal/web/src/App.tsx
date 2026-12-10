// Loads who is signed in, then shows the page for the current path.
import { useEffect, useState } from "react";
import { api, ApiError, authClient, type Viewer } from "./lib/api";
import { Link, match, navigate, usePath } from "./lib/router";
import { Admin } from "./pages/Admin";
import { BotPage } from "./pages/BotPage";
import { Home } from "./pages/Home";
import { SignIn } from "./pages/SignIn";
import { Tenant } from "./pages/Tenant";

export function App() {
  const path = usePath();
  const [viewer, setViewer] = useState<Viewer | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const loadViewer = () =>
    api<Viewer>("/me")
      .then(setViewer)
      .catch((e) => (e instanceof ApiError && e.status === 401 ? setViewer(null) : setError(String(e.message))));
  useEffect(() => {
    void loadViewer();
  }, []);

  if (error) return <div className="p-8 alert alert-error">{error}</div>;
  if (viewer === undefined) return <div className="min-h-screen grid place-items-center"><span className="loading loading-spinner" /></div>;
  if (viewer === null) return <SignIn onSignedIn={() => void loadViewer()} />;

  const signOut = async () => {
    await authClient.signOut();
    setViewer(null);
    navigate("/");
  };

  return (
    <div className="min-h-screen bg-base-200">
      <div className="navbar bg-base-100 shadow-sm px-4">
        <div className="flex-1">
          <Link to="/" className="text-lg font-semibold">Agent Platform</Link>
        </div>
        <div className="dropdown dropdown-end">
          <div tabIndex={0} role="button" className="btn btn-ghost btn-circle avatar placeholder">
            {viewer.image ? (
              <div className="w-9 rounded-full"><img src={viewer.image} alt="" referrerPolicy="no-referrer" /></div>
            ) : (
              <div className="w-9 rounded-full bg-neutral text-neutral-content"><span>{viewer.name[0]}</span></div>
            )}
          </div>
          <ul tabIndex={0} className="menu dropdown-content bg-base-100 rounded-box shadow mt-2 w-56 z-10">
            <li className="menu-title truncate">{viewer.email}</li>
            <li><Link to="/">Home</Link></li>
            {viewer.isPlatformAdmin && <li><Link to="/admin">Platform administration</Link></li>}
            <li><button onClick={signOut}>Sign out</button></li>
          </ul>
        </div>
      </div>
      <main className="max-w-6xl mx-auto p-4 sm:p-6">{route(path, viewer, loadViewer)}</main>
    </div>
  );
}

function route(path: string, viewer: Viewer, reloadViewer: () => Promise<void>) {
  if (path === "/") return <Home viewer={viewer} onChanged={reloadViewer} />;
  let p;
  if ((p = match("/t/:tenantId", path))) return <Tenant key={p.tenantId} tenantId={p.tenantId} />;
  if ((p = match("/b/:botId", path))) return <BotPage key={p.botId} botId={p.botId} />;
  if (path === "/admin" && viewer.isPlatformAdmin) return <Admin />;
  return (
    <div className="alert">
      Page not found. <Link to="/" className="link">Go home</Link>
    </div>
  );
}
