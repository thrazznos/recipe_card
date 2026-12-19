import { NextRequest, NextResponse } from "next/server";
import { lookup as dnsLookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import * as cheerio from "cheerio";
import { Agent, fetch as undiciFetch } from "undici";

export const runtime = "nodejs";

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

class UnsafeDestinationError extends Error {}
class ResponseTooLargeError extends Error {}
class RedirectLimitError extends Error {}

function isPublicAddress(address: string): boolean {
    try {
        return ipaddr.process(address).range() === "unicast";
    } catch {
        return false;
    }
}

async function validatePublicUrl(url: URL): Promise<void> {
    if (
        (url.protocol !== "http:" && url.protocol !== "https:") ||
        url.username ||
        url.password
    ) {
        throw new UnsafeDestinationError();
    }

    const hostname = url.hostname
        .replace(/^\[|\]$/g, "")
        .toLowerCase()
        .replace(/\.$/, "");

    if (
        !hostname ||
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal") ||
        hostname.endsWith(".lan") ||
        hostname.endsWith(".home.arpa")
    ) {
        throw new UnsafeDestinationError();
    }

    if (ipaddr.isValid(hostname)) {
        if (!isPublicAddress(hostname)) {
            throw new UnsafeDestinationError();
        }
        return;
    }

    const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
        throw new UnsafeDestinationError();
    }
}

function createSafeDispatcher(): Agent {
    return new Agent({
        connect: {
            lookup(hostname, options, callback) {
                dnsLookup(hostname, { all: true, verbatim: true })
                    .then((resolved) => {
                        const addresses = resolved.filter(
                            ({ family }) => !options.family || family === options.family
                        );
                        if (
                            !addresses.length ||
                            addresses.some(({ address }) => !isPublicAddress(address))
                        ) {
                            callback(
                                Object.assign(new Error("Blocked non-public destination"), { code: "EACCES" }),
                                "",
                                0
                            );
                            return;
                        }

                        if (options.all) {
                            callback(null, addresses);
                        } else {
                            callback(null, addresses[0].address, addresses[0].family);
                        }
                    })
                    .catch((error: unknown) => {
                        const lookupError =
                            error instanceof Error ? error : new Error("DNS lookup failed");
                        if (!("code" in lookupError)) {
                            Object.assign(lookupError, { code: "ENOTFOUND" });
                        }
                        callback(lookupError as NodeJS.ErrnoException, "", 0);
                    });
            },
        },
    });
}

async function fetchPublicPage(
    initialUrl: URL,
    dispatcher: Agent,
    signal: AbortSignal
): Promise<{ response: Awaited<ReturnType<typeof undiciFetch>>; url: URL }> {
    let url = initialUrl;

    for (let redirects = 0; ; redirects += 1) {
        await validatePublicUrl(url);
        const response = await undiciFetch(url, {
            dispatcher,
            redirect: "manual",
            headers: {
                "User-Agent":
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
                Accept: "text/html,application/xhtml+xml",
                "Accept-Language": "en-US,en;q=0.9",
            },
            signal,
        });

        if (!REDIRECT_STATUSES.has(response.status)) {
            return { response, url };
        }

        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) {
            return { response, url };
        }
        if (redirects >= MAX_REDIRECTS) {
            throw new RedirectLimitError();
        }
        url = new URL(location, url);
    }
}

async function readLimitedHtml(
    response: Awaited<ReturnType<typeof undiciFetch>>
): Promise<string> {
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
        await response.body?.cancel();
        throw new ResponseTooLargeError();
    }

    const reader = response.body?.getReader();
    if (!reader) {
        return "";
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            totalBytes += value.byteLength;
            if (totalBytes > MAX_RESPONSE_BYTES) {
                await reader.cancel();
                throw new ResponseTooLargeError();
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const html = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
        html.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder().decode(html);
}

export async function POST(req: NextRequest) {
    try {
        const body = await req.json();
        const { url } = body;

        if (typeof url !== "string" || !url) {
            return NextResponse.json({ code: "INVALID_URL" }, { status: 400 });
        }

        let parsedUrl: URL;
        try {
            parsedUrl = new URL(url);
        } catch {
            return NextResponse.json({ code: "INVALID_URL" }, { status: 400 });
        }

        const dispatcher = createSafeDispatcher();
        const timeout = AbortSignal.timeout(15_000);
        let html: string;
        try {
            const { response, url: finalUrl } = await fetchPublicPage(parsedUrl, dispatcher, timeout);
            if (!response.ok) {
                await response.body?.cancel();
                if (response.status === 403 || response.status === 401) {
                    return NextResponse.json(
                        { code: "ACCESS_BLOCKED" },
                        { status: response.status }
                    );
                }
                if (response.status === 429) {
                    return NextResponse.json({ code: "RATE_LIMITED" }, { status: 429 });
                }
                return NextResponse.json({ code: "FETCH_FAILED" }, { status: response.status });
            }
            html = await readLimitedHtml(response);
            parsedUrl = finalUrl;
        } catch (error) {
            if (error instanceof UnsafeDestinationError) {
                return NextResponse.json({ code: "BLOCKED_DESTINATION" }, { status: 400 });
            }
            if (error instanceof ResponseTooLargeError) {
                return NextResponse.json({ code: "PAGE_TOO_LARGE" }, { status: 413 });
            }
            const isTimeout = timeout.aborted;
            return NextResponse.json(
                {
                    code: error instanceof RedirectLimitError
                        ? "FETCH_FAILED"
                        : isTimeout
                            ? "TIMEOUT"
                            : "UNREACHABLE",
                },
                { status: isTimeout ? 504 : 502 }
            );
        } finally {
            await dispatcher.close();
        }

        // 2. Parse HTML with Cheerio
        const $ = cheerio.load(html);

        // 3. Find LD+JSON data
        let recipeData: any = null;

        $('script[type="application/ld+json"]').each((_, element) => {
            try {
                const data = JSON.parse($(element).html() || "{}");

                // Helper to find Recipe entity in graph or array
                const findRecipe = (obj: any): any => {
                    if (Array.isArray(obj)) {
                        return obj.find(item => findRecipe(item));
                    }
                    if (obj["@graph"] && Array.isArray(obj["@graph"])) {
                        return obj["@graph"].find((item: any) => item["@type"] === "Recipe" || (Array.isArray(item["@type"]) && item["@type"].includes("Recipe")));
                    }
                    if (obj["@type"] === "Recipe" || (Array.isArray(obj["@type"]) && obj["@type"].includes("Recipe"))) {
                        return obj;
                    }
                    return null;
                };

                const found = findRecipe(data);
                if (found) {
                    recipeData = found;
                    return false; // break loop
                }
            } catch (e) {
                console.error("Error parsing JSON-LD", e);
            }
        });

        if (!recipeData) {
            return NextResponse.json({ code: "RECIPE_DATA_MISSING" }, { status: 404 });
        }

        // 4. Normalize Data
        // Clean up ingredients (sometimes they are just strings, sometimes objects)
        const ingredients = Array.isArray(recipeData.recipeIngredient)
            ? recipeData.recipeIngredient
            : [];

        // Clean up instructions
        let instructions: string[] = [];
        if (Array.isArray(recipeData.recipeInstructions)) {
            recipeData.recipeInstructions.forEach((inst: any) => {
                if (typeof inst === 'string') {
                    instructions.push(inst);
                } else if (inst.text) {
                    instructions.push(inst.text);
                } else if (inst.itemListElement) {
                    // Handling HowToStep wrapped in HowToSection possibly
                    inst.itemListElement.forEach((step: any) => {
                        if (step.text) instructions.push(step.text);
                    });
                }
            });
        } else if (typeof recipeData.recipeInstructions === 'string') {
            instructions = [recipeData.recipeInstructions];
        }

        // Helper to extract image URL
        const getImageUrl = (image: any): string | undefined => {
            if (!image) return undefined;
            if (typeof image === 'string') return image;
            if (Array.isArray(image)) {
                return getImageUrl(image[0]);
            }
            if (typeof image === 'object') {
                return image.url || image.contentUrl || undefined;
            }
            return undefined;
        };

        const cleanedData = {
            title: recipeData.name,
            image: getImageUrl(recipeData.image),
            description: recipeData.description,
            ingredients: ingredients,
            instructions: instructions,
            prepTime: recipeData.prepTime,
            cookTime: recipeData.cookTime,
            totalTime: recipeData.totalTime,
            yield: recipeData.recipeYield ? (Array.isArray(recipeData.recipeYield) ? recipeData.recipeYield[0] : recipeData.recipeYield) : null,
            url: parsedUrl.toString()
        };

        return NextResponse.json(cleanedData);

    } catch (error: any) {
        console.error("Scraping error:", error);
        return NextResponse.json({ code: "INTERNAL_ERROR" }, { status: 500 });
    }
}
