import type { ReactNode } from "react";
import "daisyui/daisyui.css";
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light">
      <body>{children}</body>
    </html>
  );
}
