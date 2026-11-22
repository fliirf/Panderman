import { Suspense } from "react";
import { ResetPasswordForm } from "@/components/auth-forms";

export const metadata = { title: "Atur ulang password" };

export default function Page() {
  return <Suspense><ResetPasswordForm /></Suspense>;
}
