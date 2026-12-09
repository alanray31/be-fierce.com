<?php
declare(strict_types=1);

require dirname(__DIR__) . '/backend/professor-portal/src/Portal.php';

function expect(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

function responseBody(array $response): array
{
    return json_decode($response['body'], true, flags: JSON_THROW_ON_ERROR);
}

function createFixture(string $sample, string $path = 'docs/example.md'): string
{
    $root = sys_get_temp_dir() . '/academic-portal-' . bin2hex(random_bytes(8));
    foreach (['data', 'public'] as $directory) {
        mkdir($root . '/' . $directory, 0700, true);
    }
    copy(dirname(__DIR__) . '/backend/professor-portal/public/index.html', $root . '/public/index.html');
    $id = 'awsrepo-test-source';
    file_put_contents($root . '/data/source-index.json', json_encode([[
        'id' => $id,
        'project' => 'AWS platform',
        'repository' => 'awsrepo',
        'path' => $path,
        'language' => 'md',
        'revision' => str_repeat('a', 40),
        'sha256' => hash('sha256', $sample),
    ]], JSON_THROW_ON_ERROR));
    return $root;
}

function removeFixture(string $root): void
{
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST,
    );
    foreach ($iterator as $item) {
        $item->isDir() ? rmdir($item->getPathname()) : unlink($item->getPathname());
    }
    rmdir($root);
}

$sample = "## Safe source\n";
$root = createFixture($sample);
try {
    putenv('COGNITO_DOMAIN=review-test.auth.us-east-1.amazoncognito.com');
    putenv('COGNITO_CLIENT_ID=public-client-id');
    putenv('PORTAL_URL=https://review.example.test');
    $fetchCalls = [];
    $portal = new Portal($root, static function (string $url, int $maxBytes) use (&$fetchCalls, $sample): array {
        $fetchCalls[] = [$url, $maxBytes];
        return ['status' => 200, 'body' => $sample];
    });

    $anonymous = $portal->handle('GET', '/api/projects');
    expect($anonymous['status'] === 401, 'Anonymous API requests must be denied.');

    $unverified = $portal->handle('GET', '/api/projects', [], [
        'email_verified' => 'false',
        'cognito:groups' => ['ShastaCollege-Professors'],
    ]);
    expect($unverified['status'] === 401, 'Unverified identities must be denied.');

    $claims = [
        'email' => 'professor@example.test',
        'email_verified' => 'true',
        'cognito:groups' => ['ShastaCollege-Professors'],
    ];
    $projects = responseBody($portal->handle('GET', '/api/projects', [], $claims));
    expect($projects['accountId'] === '856551316572', 'Authenticated professors should see the scoped project overview.');

    $sourceResponse = $portal->handle('GET', '/api/source', ['id' => 'awsrepo-test-source'], $claims);
    $source = responseBody($sourceResponse);
    expect($sourceResponse['status'] === 200 && $source['contents'] === $sample, 'Pinned source must be returned after hash verification.');
    expect($fetchCalls[0][0] === 'https://raw.githubusercontent.com/alanray31/awsrepo/' . str_repeat('a', 40) . '/docs/example.md', 'Source requests must use a fixed host, repo, commit, and allowlisted path.');
    expect($fetchCalls[0][1] === 262144, 'Source requests must use the configured size limit.');

    $mismatchedPortal = new Portal($root, static fn (): array => ['status' => 200, 'body' => 'modified source']);
    $mismatched = $mismatchedPortal->handle('GET', '/api/source', ['id' => 'awsrepo-test-source'], $claims);
    expect($mismatched['status'] === 502, 'Source whose digest differs from the pinned index must be rejected.');

    $missing = $portal->handle('GET', '/api/source', ['id' => '../outside'], $claims);
    expect($missing['status'] === 404, 'Unlisted path-like identifiers must not resolve.');

    $wrongMethod = $portal->handle('POST', '/api/projects', [], $claims);
    expect($wrongMethod['status'] === 405, 'Only GET requests are allowed.');

    $page = $portal->handle('GET', '/');
    expect($page['status'] === 200 && !str_contains($page['body'], '@@COGNITO_'), 'Public login page configuration must be safely rendered.');
    $callback = $portal->handle('GET', '/auth/callback');
    expect($callback['status'] === 200 && str_contains($callback['body'], '/assets/portal.js'), 'OAuth callback must load the client that exchanges the authorization code.');
} finally {
    removeFixture($root);
    putenv('COGNITO_DOMAIN');
    putenv('COGNITO_CLIENT_ID');
    putenv('PORTAL_URL');
}

$unsafeRoot = createFixture($sample, '../secret.txt');
try {
    try {
        new Portal($unsafeRoot, static fn (): array => ['status' => 200, 'body' => '']);
        throw new RuntimeException('Unsafe source paths must be rejected during index loading.');
    } catch (RuntimeException $error) {
        expect(str_contains($error->getMessage(), 'unsafe path'), 'Unsafe path rejection should be explicit.');
    }
} finally {
    removeFixture($unsafeRoot);
}

echo "Professor portal tests passed.\n";
