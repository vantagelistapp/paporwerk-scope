import type { Metadata } from "next";
import Link from "next/link";
import { LoginForm } from "./form";
export const metadata: Metadata = { title: "Log in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">Welcome back</h1>
      <p className="mt-1 text-muted">Log in to continue documenting.</p>
      <LoginForm next={next} />
      <p className="mt-6 text-center text-sm text-muted">
        New to Scope? <Link href="/register" className="font-medium text-brand hover:underline">Create an account</Link>
      </p>
    </div>
  );
}
