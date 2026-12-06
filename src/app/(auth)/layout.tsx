/**
 * Auth screens (welcome, sign in, register, forgot password): dark, centered, single column.
 * Each page renders its own hero (logo size differs per screen, as in the mockup).
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh justify-center bg-bg">
      <main className="relative flex w-full max-w-md flex-col">{children}</main>
    </div>
  );
}
