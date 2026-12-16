import Link from "next/link";

import { signOut } from "../../app/login/actions";
import { FormSubmit } from "./form-submit";

const links = [
  { href: "/", label: "Dashboard" },
  { href: "/campaigns", label: "Campaigns" },
  { href: "/prospects", label: "Prospects" },
];

export function SignOutForm() {
  return <form action={signOut} className="sign-out"><FormSubmit label="Sign out" pendingLabel="Signing out…" /></form>;
}

export function Navigation() {
  return (
    <header className="site-header">
      <Link className="brand" href="/">Rank Local <span>Growth OS</span></Link>
      <nav aria-label="Primary navigation">
        {links.map((link) => <Link key={link.href} href={link.href}>{link.label}</Link>)}
      </nav>
      <SignOutForm />
    </header>
  );
}
