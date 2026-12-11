<?php
declare(strict_types=1);

require dirname(__DIR__) . '/src/Portal.php';

try {
    $context = json_decode($_SERVER['LAMBDA_REQUEST_CONTEXT'] ?? '{}', true, flags: JSON_THROW_ON_ERROR);
    $claims = $context['authorizer']['jwt']['claims'] ?? [];
    $portal = new Portal(dirname(__DIR__));
    $response = $portal->handle(
        $_SERVER['REQUEST_METHOD'] ?? 'GET',
        parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/',
        $_GET,
        is_array($claims) ? $claims : [],
    );
    http_response_code($response['status']);
    foreach ($response['headers'] as $name => $value) {
        header($name . ': ' . $value);
    }
    echo $response['body'];
} catch (Throwable $error) {
    error_log('Professor portal request failed: ' . $error->getMessage());
    http_response_code(503);
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo 'The academic review portal is temporarily unavailable.';
}
