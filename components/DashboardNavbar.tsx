"use client";

import { useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, LogOut } from "lucide-react";
import { SHOW_AGRIPLOT, navLinks } from "@/lib/data";
import { usePlotStore } from "@/lib/plotStore";

export default function DashboardNavbar() {
  const router = useRouter();
  const { userName, clear, refreshUser, loadWorkspace, flushWorkspace } = usePlotStore();

  useEffect(() => {
    refreshUser();
    // Plots and results are saved to the account; bring them back after a new login.
    void loadWorkspace();
  }, [refreshUser, loadWorkspace]);

  const logout = async () => {
    await flushWorkspace();
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    clear();
    router.push("/");
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/90 backdrop-blur">
      <nav
        className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6 lg:px-8"
        aria-label="Primary"
      >
        <Link href="/" className="flex items-center" aria-label="Averos home">
          <Image
            src="/AVEROS-logo.png"
            alt="Averos"
            width={2254}
            height={771}
            priority
            className="h-8 w-auto"
          />
        </Link>

        <ul className="hidden items-center gap-8 md:flex">
          {navLinks.map((link) => (
            <li key={link.label}>
              <Link
                href={link.href}
                className="text-sm font-medium text-slate-600 transition-colors hover:text-navy"
              >
                {link.label}
              </Link>
            </li>
          ))}
          {SHOW_AGRIPLOT && (
            <li>
              <Link
                href="/agriplot"
                className="text-sm font-medium text-slate-600 transition-colors hover:text-navy"
              >
                AgriPlot Subscription
              </Link>
            </li>
          )}
          <li>
            <Link
              href="/contact"
              className="text-sm font-medium text-slate-600 transition-colors hover:text-navy"
            >
              Contact Us
            </Link>
          </li>
          <li>
            <Link
              href="/about"
              className="text-sm font-medium text-slate-600 transition-colors hover:text-navy"
            >
              About Us
            </Link>
          </li>
        </ul>

        <div className="flex items-center gap-3">
          <span className="hidden text-sm text-slate-500 sm:inline">
            Hi, {userName}
          </span>
          <Link
            href="/dashboard"
            className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-navy-mid"
          >
            Go to dashboard
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
          <button
            type="button"
            onClick={logout}
            aria-label="Log out"
            className="rounded-lg p-2 text-navy hover:bg-slate-100"
          >
            <LogOut className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </nav>
    </header>
  );
}
