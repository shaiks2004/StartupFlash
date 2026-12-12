<?php

declare(strict_types=1);

function startupflash_api_origin(): ?string
{
    $configured = getenv('STARTUPFLASH_API_BASE_URL');
    if (!is_string($configured) || $configured === '') {
        return null;
    }

    $parts = parse_url($configured);
    if (!is_array($parts)
        || ($parts['scheme'] ?? '') !== 'https'
        || empty($parts['host'])
        || isset($parts['user'])
        || isset($parts['pass'])
        || !in_array($parts['path'] ?? '', ['', '/'], true)
        || isset($parts['query'])
        || isset($parts['fragment'])) {
        return null;
    }

    $origin = 'https://' . $parts['host'];
    if (isset($parts['port'])) {
        if ($parts['port'] < 1 || $parts['port'] > 65535) {
            return null;
        }
        $origin .= ':' . $parts['port'];
    }

    return $origin;
}

function startupflash_api_get(string $path): array
{
    $origin = startupflash_api_origin();
    if ($origin === null || !preg_match('#^/api/v1/articles(?:/[A-Za-z0-9%-]+)?(?:\?.*)?$#', $path)) {
        return ['status' => 0, 'data' => null];
    }

    $url = $origin . $path;
    $body = false;
    $status = 0;

    if (function_exists('curl_init')) {
        $curl = curl_init($url);
        curl_setopt_array($curl, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_TIMEOUT => 8,
            CURLOPT_MAXFILESIZE => 5242880,
            CURLOPT_HTTPHEADER => ['Accept: application/json'],
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
        ]);
        $body = curl_exec($curl);
        $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        curl_close($curl);
    } else {
        $context = stream_context_create([
            'http' => [
                'method' => 'GET',
                'timeout' => 8,
                'ignore_errors' => true,
                'follow_location' => 0,
                'header' => "Accept: application/json\r\n",
            ],
            'ssl' => [
                'verify_peer' => true,
                'verify_peer_name' => true,
            ],
        ]);
        $body = @file_get_contents($url, false, $context);
        if (isset($http_response_header) && is_array($http_response_header)) {
            foreach ($http_response_header as $header) {
                if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $header, $matches)) {
                    $status = (int) $matches[1];
                    break;
                }
            }
        }
    }

    if (!is_string($body) || strlen($body) > 5242880) {
        return ['status' => $status, 'data' => null];
    }

    $data = json_decode($body, true);
    return [
        'status' => $status,
        'data' => is_array($data) ? $data : null,
    ];
}
