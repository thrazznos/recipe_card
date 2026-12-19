"use client";

import { useState } from "react";
import { RecipeCard, RecipeData } from "@/components/RecipeCard";

type ScrapeError = {
  title: string;
  message: string;
};

const scrapeErrors: Record<string, ScrapeError> = {
  INVALID_URL: {
    title: "Check the link",
    message: "Enter a complete recipe link starting with http:// or https://.",
  },
  BLOCKED_DESTINATION: {
    title: "That address can't be fetched",
    message: "For safety, the app only fetches public websites. Check the link and try a public recipe page.",
  },
  PAGE_TOO_LARGE: {
    title: "This page is too large to process",
    message: "Try a simpler recipe page with less content.",
  },
  ACCESS_BLOCKED: {
    title: "This site did not allow the request",
    message: "The site requires sign-in or blocks automated access. Check its terms or look for an official recipe API. This app cannot override the site's access rules.",
  },
  RATE_LIMITED: {
    title: "The site is temporarily limiting requests",
    message: "Wait a while before trying again, or check whether the site offers an official API.",
  },
  RECIPE_DATA_MISSING: {
    title: "We couldn't find recipe data",
    message: "This page may not publish recipe details in a format this app can read. Try another recipe page that allows automated access, or enter the recipe manually.",
  },
  TIMEOUT: {
    title: "The site took too long to respond",
    message: "Try again later. If the problem continues, the site may be unavailable or may not accept automated requests.",
  },
  UNREACHABLE: {
    title: "We couldn't reach the site",
    message: "Check the link and your connection, then try again.",
  },
  FETCH_FAILED: {
    title: "The site couldn't provide the page",
    message: "The site returned an error. Try again later or check whether it offers an official recipe API.",
  },
  INTERNAL_ERROR: {
    title: "Something went wrong",
    message: "The app couldn't process this page. Please try again later.",
  },
};

export default function Home() {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ScrapeError | null>(null);
  const [recipeData, setRecipeData] = useState<RecipeData | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url) return;
    setLoading(true);
    setError(null);
    setRecipeData(null);

    try {
      const res = await fetch('/api/scrape', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });

      const data = await res.json();

      if (!res.ok) {
        setError(
          scrapeErrors[data.code] ?? {
            title: "We couldn't create the recipe card",
            message: "The request failed. Check the link and try again later.",
          }
        );
        return;
      }

      setRecipeData(data);
    } catch (err: unknown) {
      console.error(err);
      setError({
        title: "We couldn't reach the app",
        message: "Check your connection and try again.",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-100 via-purple-50 to-pink-100 dark:from-gray-900 dark:via-purple-900 dark:to-gray-900 flex flex-col items-center py-12 px-4 sm:px-6 lg:px-8 text-slate-800 dark:text-slate-100">
      <div className="max-w-4xl w-full space-y-8">
        <div className="text-center print:hidden">
          <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl bg-clip-text text-transparent bg-gradient-to-r from-indigo-600 to-purple-600 dark:from-indigo-400 dark:to-purple-400">
            Recipe Card Maker
          </h1>
          <p className="mt-2 text-lg text-slate-600 dark:text-slate-400">
            Turn any web recipe into a printable card instantly.
          </p>
        </div>

        <div className="bg-white dark:bg-slate-800 py-8 px-4 shadow-xl sm:rounded-lg sm:px-10 border border-slate-200 dark:border-slate-700 print:hidden">
          <form className="space-y-6" onSubmit={handleSubmit}>
            <div>
              <label htmlFor="url" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                Recipe URL
              </label>
              <div className="mt-1 flex rounded-md shadow-sm">
                <input
                  type="url"
                  name="url"
                  id="url"
                  required
                  className="flex-1 block w-full rounded-md border-slate-300 dark:border-slate-600 py-3 px-4 focus:border-indigo-500 focus:ring-indigo-500 text-slate-900 dark:text-white dark:bg-slate-700 sm:text-sm"
                  placeholder="https://www.allrecipes.com/recipe/..."
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>
            </div>

            <div>
              <button
                type="submit"
                disabled={loading}
                className={`w-full flex justify-center py-3 px-4 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 transition-colors ${loading ? "opacity-75 cursor-not-allowed" : ""
                  }`}
              >
                {loading ? "Processing..." : "Create Recipe Card"}
              </button>
            </div>
          </form>

          <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
            Only use recipe pages that allow automated access. Check the site&apos;s terms; this app can&apos;t verify permission or robots.txt rules.
          </p>

          {error && (
            <div
              className="mt-4 rounded-md border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
              role="alert"
              aria-live="assertive"
            >
              <h2 className="font-semibold">{error.title}</h2>
              <p className="mt-1 text-sm">{error.message}</p>
            </div>
          )}
        </div>

        {/* Result Area */}
        <div className="mt-8 flex justify-center">
          {recipeData && <RecipeCard data={recipeData} />}
        </div>
      </div>
    </div>
  );
}
