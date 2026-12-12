<?php

declare(strict_types=1);

require_once __DIR__ . '/startupflash-api.php';

const STARTUPFLASH_SITEMAP_ORIGIN = 'https://startupflash.in';
const STARTUPFLASH_SITEMAP_MAX_PAGE = 1000;

function startupflash_sitemap_failure(): void
{
    http_response_code(503);
    header('Content-Type: text/plain; charset=UTF-8');
    header('Cache-Control: no-store');
    echo 'Sitemap temporarily unavailable';
    exit;
}

function startupflash_sitemap_date($value): ?string
{
    if (!is_string($value)
        || !preg_match('/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/', $value)) {
        return null;
    }

    try {
        $date = new DateTimeImmutable($value);
        return $date->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s\Z');
    } catch (Throwable $error) {
        return null;
    }
}

function startupflash_sitemap_location(string $path): string
{
    return htmlspecialchars(
        STARTUPFLASH_SITEMAP_ORIGIN . $path,
        ENT_XML1 | ENT_QUOTES,
        'UTF-8'
    );
}

$staticPaths = [
    '/',
    '/flash-view',
    '/metrics',
    '/funding',
    '/founders',
    '/companies',
    '/library',
    '/search',
    '/get-featured',
    '/about-us',
    '/contact',
    '/advertise',
    '/privacy',
    '/cookies',
    '/editorial-policy',
    '/disclaimer',
    '/terms',
];

$locations = [];
foreach ($staticPaths as $path) {
    $locations[] = ['path' => $path, 'lastmod' => null];
}

$page = 1;
$totalPages = null;
$seenSlugs = [];
while ($totalPages === null || $page <= $totalPages) {
    if ($page > STARTUPFLASH_SITEMAP_MAX_PAGE) {
        startupflash_sitemap_failure();
    }

    $result = startupflash_api_get(
        '/api/v1/articles?' . http_build_query(['page' => $page, 'limit' => 50])
    );
    $response = $result['data'];
    $articles = $response['data'] ?? null;
    $pagination = $response['pagination'] ?? null;
    if ($result['status'] !== 200
        || !is_array($articles)
        || !is_array($pagination)
        || (int) ($pagination['page'] ?? 0) !== $page
        || !is_numeric($pagination['totalPages'] ?? null)
        || !is_bool($pagination['hasMore'] ?? null)) {
        startupflash_sitemap_failure();
    }

    $reportedTotalPages = (int) $pagination['totalPages'];
    if ($reportedTotalPages < 0 || $reportedTotalPages > STARTUPFLASH_SITEMAP_MAX_PAGE
        || ($totalPages !== null && $reportedTotalPages !== $totalPages)) {
        startupflash_sitemap_failure();
    }
    $totalPages = $reportedTotalPages;

    foreach ($articles as $article) {
        if (!is_array($article)) {
            startupflash_sitemap_failure();
        }
        $slug = $article['slug'] ?? null;
        if (!is_string($slug)
            || $slug === ''
            || $slug === '.'
            || $slug === '..'
            || preg_match('/[\/\\\\\s?#\x00-\x1f\x7f]/u', $slug)) {
            startupflash_sitemap_failure();
        }
        if (isset($seenSlugs[$slug])) {
            continue;
        }

        $seenSlugs[$slug] = true;
        $locations[] = [
            'path' => '/article/' . rawurlencode($slug),
            'lastmod' => startupflash_sitemap_date($article['modifiedAt'] ?? null),
        ];
    }

    $hasMore = $pagination['hasMore'];
    if (($page < $totalPages && !$hasMore)
        || ($page >= $totalPages && $hasMore)) {
        startupflash_sitemap_failure();
    }
    $page++;
    if ($totalPages === 0) {
        break;
    }
}

$xml = '<?xml version="1.0" encoding="UTF-8"?>' . "\n"
    . '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
foreach ($locations as $location) {
    $xml .= "  <url>\n"
        . '    <loc>' . startupflash_sitemap_location($location['path']) . "</loc>\n";
    if ($location['lastmod'] !== null) {
        $xml .= '    <lastmod>' . htmlspecialchars(
            $location['lastmod'],
            ENT_XML1 | ENT_QUOTES,
            'UTF-8'
        ) . "</lastmod>\n";
    }
    $xml .= "  </url>\n";
}
$xml .= "</urlset>\n";

header('Content-Type: application/xml; charset=UTF-8');
header('Cache-Control: public, max-age=300, s-maxage=300, stale-while-revalidate=600');
echo $xml;
