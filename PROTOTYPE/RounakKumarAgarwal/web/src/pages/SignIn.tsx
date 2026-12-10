import { useEffect, useState } from "react";
import { authClient } from "../lib/api";

/** Google sign-in. Local test deployments can also enable email + password (never in production). */
export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<{ google: boolean; devPassword: boolean } | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    fetch("/api/auth-options").then((r) => r.json()).then(setOptions, () => setOptions({ google: true, devPassword: false }));
  }, []);

  const google = async () => {
    const res = await authClient.signIn.social({ provider: "google", callbackURL: "/" });
    if (res.error) setError(res.error.message ?? "Sign-in failed");
  };
  const withPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authClient.signIn.email({ email, password });
    if (res.error) setError(res.error.message ?? "Sign-in failed");
    else onSignedIn();
  };

  return (
    <div className="min-h-screen grid place-items-center bg-base-200 p-4">
      <div className="card w-full max-w-sm bg-base-100 shadow">
        <div className="card-body items-center text-center gap-4">
          <h1 className="card-title text-2xl">Agent Platform</h1>
          <p className="text-base-content/70">Sign in to manage your bots.</p>
          {options?.google !== false && (
            <button className="btn btn-primary w-full" onClick={google}>
              Sign in with Google
            </button>
          )}
          {options?.google === false && <p className="text-sm text-base-content/60">Google sign-in is not configured on this deployment.</p>}
          {options?.devPassword && (
            <form onSubmit={withPassword} className="w-full space-y-2 text-left">
              <div className="divider text-xs">Local test sign-in</div>
              <input className="input input-bordered w-full" type="email" placeholder="Email" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              <input className="input input-bordered w-full" type="password" placeholder="Password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              <button className="btn w-full" type="submit">Sign in</button>
            </form>
          )}
          {error && <div className="alert alert-error text-sm">{error}</div>}
        </div>
      </div>
    </div>
  );
}
