import Link from "next/link";

export default function HomePage() {
  return (
    <main className="oauth-page">
      <section className="oauth-card">
        <p className="eyebrow">ENGINEERING DIRECTOR</p>
        <h1>Secure authorization</h1>
        <p className="muted">This site is used only to sign in and review authorization requests from Engineering Director.</p>
        <p><Link href="/auth/sign-in/">Continue to sign in</Link></p>
      </section>
    </main>
  );
}
