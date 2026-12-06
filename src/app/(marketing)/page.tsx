import { redirect } from "next/navigation";

/** The front door is the app's welcome screen (mockup screen 1); the product overview lives at /about. */
export default function Home() {
  redirect("/welcome");
}
