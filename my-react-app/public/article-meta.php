<?php

declare(strict_types=1);

require_once __DIR__ . '/startupflash-api.php';

const STARTUPFLASH_SITE_URL = 'https://startupflash.in';

function startupflash_escape(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function startupflash_text($value): string
{
    $text = is_string($value) ? strip_tags($value) : '';
    return trim(html_entity_decode(
        preg_replace('/\s+/', ' ', $text),
        ENT_QUOTES | ENT_HTML5,
        'UTF-8'
    ));
}

function startupflash_shell(): string
{
    $index = __DIR__ . '/index.html';
    return is_file($index) ? (string) file_get_contents($index) : '';
}

function startupflash_article_canonical(string $slug, $stored): string
{
    $fallback = STARTUPFLASH_SITE_URL . '/article/' . rawurlencode($slug);
    if (!is_string($stored)) {
        return $fallback;
    }

    $parts = parse_url($stored);
    if (!is_array($parts)
        || ($parts['scheme'] ?? '') !== 'https'
        || strtolower($parts['host'] ?? '') !== 'startupflash.in'
        || isset($parts['user'])
        || isset($parts['pass'])
        || isset($parts['query'])
        || isset($parts['fragment'])
        || ($parts['path'] ?? '') !== '/article/' . rawurlencode($slug)) {
        return $fallback;
    }

    return $fallback;
}

function startupflash_public_image($value): string
{
    if (!is_string($value) || $value === '') {
        return '';
    }

    $parts = parse_url($value);
    if (!is_array($parts)
        || ($parts['scheme'] ?? '') !== 'https'
        || empty($parts['host'])
        || isset($parts['user'])
        || isset($parts['pass'])) {
        return '';
    }

    return $value;
}

function startupflash_metadata(string $slug, array $article): string
{
    $seo = is_array($article['seo'] ?? null) ? $article['seo'] : [];
    $openGraph = is_array($seo['openGraph'] ?? null) ? $seo['openGraph'] : [];
    $author = is_array($article['author'] ?? null) ? $article['author'] : [];
    $featuredImage = is_array($article['featuredImage'] ?? null)
        ? $article['featuredImage']
        : [];

    $title = startupflash_text($seo['title'] ?? '')
        ?: startupflash_text($article['title'] ?? '')
        ?: 'StartupFlash article';
    $description = startupflash_text($seo['description'] ?? '')
        ?: startupflash_text($article['excerpt'] ?? '')
        ?: 'StartupFlash startup and business news.';
    $ogTitle = startupflash_text($openGraph['title'] ?? '') ?: $title;
    $ogDescription = startupflash_text($openGraph['description'] ?? '') ?: $description;
    $image = startupflash_public_image($featuredImage['publicUrl'] ?? '')
        ?: startupflash_public_image($openGraph['imageUrl'] ?? '');
    $canonical = startupflash_article_canonical($slug, $seo['canonicalUrl'] ?? null);
    $authorName = startupflash_text($author['displayName'] ?? '') ?: 'StartupFlash';
    $published = startupflash_text($article['publishedAt'] ?? '');
    $modified = startupflash_text($article['modifiedAt'] ?? '');

    $jsonLd = json_encode([
        '@context' => 'https://schema.org',
        '@type' => 'NewsArticle',
        'headline' => $title,
        'description' => $description,
        'url' => $canonical,
        'image' => $image !== '' ? [$image] : [],
        'datePublished' => $published !== '' ? $published : null,
        'dateModified' => $modified !== '' ? $modified : null,
        'author' => ['@type' => 'Person', 'name' => $authorName],
        'publisher' => [
            '@type' => 'Organization',
            'name' => 'StartupFlash',
            'logo' => [
                '@type' => 'ImageObject',
                'url' => STARTUPFLASH_SITE_URL . '/Logo.jpeg',
            ],
        ],
        'mainEntityOfPage' => $canonical,
    ], JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);

    $metadata = "\n"
        . '<title>' . startupflash_escape($title . ' | StartupFlash') . '</title>' . "\n"
        . '<meta name="description" content="' . startupflash_escape($description) . '">' . "\n"
        . '<meta property="og:type" content="article">' . "\n"
        . '<meta property="og:site_name" content="StartupFlash">' . "\n"
        . '<meta property="og:title" content="' . startupflash_escape($ogTitle) . '">' . "\n"
        . '<meta property="og:description" content="' . startupflash_escape($ogDescription) . '">' . "\n"
        . ($image !== '' ? '<meta property="og:image" content="' . startupflash_escape($image) . '">' . "\n" : '')
        . '<meta property="og:url" content="' . startupflash_escape($canonical) . '">' . "\n"
        . '<meta name="twitter:card" content="summary_large_image">' . "\n"
        . '<meta name="twitter:title" content="' . startupflash_escape($ogTitle) . '">' . "\n"
        . '<meta name="twitter:description" content="' . startupflash_escape($ogDescription) . '">' . "\n"
        . ($image !== '' ? '<meta name="twitter:image" content="' . startupflash_escape($image) . '">' . "\n" : '')
        . '<link rel="canonical" href="' . startupflash_escape($canonical) . '">' . "\n"
        . ($published !== '' ? '<meta property="article:published_time" content="' . startupflash_escape($published) . '">' . "\n" : '')
        . ($modified !== '' ? '<meta property="article:modified_time" content="' . startupflash_escape($modified) . '">' . "\n" : '')
        . '<meta property="article:author" content="' . startupflash_escape($authorName) . '">' . "\n"
        . '<script type="application/ld+json">' . $jsonLd . '</script>' . "\n";

    $robots = $seo['robotsDirectives'] ?? [];
    if (is_array($robots)) {
        $directives = array_filter($robots, 'is_string');
        if ($directives !== []) {
            $metadata .= '<meta name="robots" content="'
                . startupflash_escape(implode(', ', $directives)) . '">' . "\n";
        }
    }

    return $metadata;
}

$slug = (string) ($_GET['slug'] ?? '');
if (!preg_match('/^[A-Za-z0-9-]+$/', $slug)) {
    http_response_code(404);
    echo startupflash_shell();
    exit;
}

$result = startupflash_api_get('/api/v1/articles/' . rawurlencode($slug));
$article = $result['data']['data'] ?? null;
if ($result['status'] !== 200 || !is_array($article)) {
    http_response_code($result['status'] === 404 ? 404 : 503);
    header('Cache-Control: no-store');
    echo startupflash_shell();
    exit;
}

$html = startupflash_shell();
$metadata = startupflash_metadata($slug, $article);
$updated = preg_replace('/<\/head>/i', $metadata . '</head>', $html, 1);
header('Content-Type: text/html; charset=UTF-8');
echo $updated !== null ? $updated : $html;
