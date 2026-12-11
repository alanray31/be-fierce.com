<?php
declare(strict_types=1);

final class Portal
{
    private const SOURCE_REPOSITORIES = [
        'awsrepo' => 'alanray31/awsrepo',
        'be-fierce.com' => 'alanray31/be-fierce.com',
        'keytouch.me' => 'alanray31/keytouch.me',
        'windows-server-2022-lab' => 'alanray31/windows-server-2022-lab',
    ];
    private const MAX_SOURCE_BYTES = 262144;

    private Closure $fetcher;
    private array $sourceIndex;

    public function __construct(
        private readonly string $root,
        ?callable $fetcher = null,
    ) {
        $this->fetcher = Closure::fromCallable($fetcher ?? self::fetchUrl(...));
        $indexPath = $this->root . '/data/source-index.json';
        $contents = file_get_contents($indexPath);
        if ($contents === false) {
            throw new RuntimeException('Academic source index is unavailable.');
        }
        $index = json_decode($contents, true, flags: JSON_THROW_ON_ERROR);
        if (!is_array($index) || !array_is_list($index)) {
            throw new RuntimeException('Academic source index is invalid.');
        }
        $this->sourceIndex = self::validateSourceIndex($index);
    }

    public function handle(string $method, string $path, array $query = [], array $claims = []): array
    {
        if ($method !== 'GET') {
            return self::response(405, 'text/plain; charset=utf-8', 'Method not allowed.');
        }

        if ($path === '/' || $path === '/auth/callback') {
            return $this->indexPage();
        }

        $assets = [
            '/assets/portal.css' => ['public/assets/portal.css', 'text/css; charset=utf-8'],
            '/assets/portal.js' => ['public/assets/portal.js', 'application/javascript; charset=utf-8'],
        ];
        if (isset($assets[$path])) {
            [$file, $contentType] = $assets[$path];
            $content = file_get_contents($this->root . '/' . $file);
            return $content === false
                ? self::response(500, 'text/plain; charset=utf-8', 'Portal asset unavailable.')
                : self::response(200, $contentType, $content);
        }

        if (!str_starts_with($path, '/api/')) {
            return self::response(404, 'text/plain; charset=utf-8', 'Not found.');
        }
        if (!self::isProfessor($claims)) {
            return self::jsonResponse(401, ['error' => 'Authentication required.']);
        }

        return match ($path) {
            '/api/projects' => self::jsonResponse(200, self::projectOverview($claims)),
            '/api/files' => self::jsonResponse(200, $this->allSources()),
            '/api/source' => $this->source($query['id'] ?? null),
            '/api/health' => $this->health(),
            default => self::response(404, 'text/plain; charset=utf-8', 'Not found.'),
        };
    }

    private function indexPage(): array
    {
        $content = file_get_contents($this->root . '/public/index.html');
        if ($content === false) {
            return self::response(500, 'text/plain; charset=utf-8', 'Portal page unavailable.');
        }

        $domain = self::configValue('COGNITO_DOMAIN');
        $clientId = self::configValue('COGNITO_CLIENT_ID');
        $portalUrl = self::configValue('PORTAL_URL');
        $content = str_replace(
            ['@@COGNITO_DOMAIN@@', '@@COGNITO_CLIENT_ID@@', '@@PORTAL_URL@@'],
            [
                htmlspecialchars($domain, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'),
                htmlspecialchars($clientId, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'),
                htmlspecialchars($portalUrl, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'),
            ],
            $content,
        );
        return self::response(200, 'text/html; charset=utf-8', $content);
    }

    private function source(mixed $id): array
    {
        if (!is_string($id) || strlen($id) > 80) {
            return self::jsonResponse(400, ['error' => 'A valid source identifier is required.']);
        }

        foreach ($this->allSources() as $source) {
            if ($source['id'] !== $id) {
                continue;
            }
            $repository = self::SOURCE_REPOSITORIES[$source['repository']] ?? null;
            if ($repository === null) {
                return self::jsonResponse(500, ['error' => 'Source configuration is invalid.']);
            }
            $encodedPath = implode('/', array_map('rawurlencode', explode('/', $source['path'])));
            $url = sprintf(
                'https://raw.githubusercontent.com/%s/%s/%s',
                $repository,
                $source['revision'],
                $encodedPath,
            );
            try {
                $result = ($this->fetcher)($url, self::MAX_SOURCE_BYTES);
            } catch (Throwable) {
                return self::jsonResponse(502, ['error' => 'Source is temporarily unavailable.']);
            }
            if (($result['status'] ?? 0) !== 200 || !is_string($result['body'] ?? null)) {
                return self::jsonResponse(502, ['error' => 'Source is temporarily unavailable.']);
            }
            if (strlen($result['body']) > self::MAX_SOURCE_BYTES
                || !hash_equals($source['sha256'], hash('sha256', $result['body']))) {
                return self::jsonResponse(502, ['error' => 'The pinned source did not match its verified snapshot.']);
            }
            return self::jsonResponse(200, [
                'source' => $source,
                'contents' => $result['body'],
            ]);
        }

        return self::jsonResponse(404, ['error' => 'Source not found.']);
    }

    private function allSources(): array
    {
        $sources = $this->sourceIndex;
        usort($sources, static fn (array $a, array $b): int => [$a['project'], $a['path']] <=> [$b['project'], $b['path']]);
        return $sources;
    }

    private function health(): array
    {
        $sites = [
            'Be-Fierce.com' => 'https://be-fierce.com/',
            'Keytouch.me' => 'https://keytouch.me/',
        ];
        $results = [];
        foreach ($sites as $name => $url) {
            try {
                $result = ($this->fetcher)($url, 1024);
                $status = (int) ($result['status'] ?? 0);
                $results[] = [
                    'site' => $name,
                    'url' => $url,
                    'status' => $status,
                    'available' => $status >= 200 && $status < 400,
                ];
            } catch (Throwable) {
                $results[] = [
                    'site' => $name,
                    'url' => $url,
                    'status' => 0,
                    'available' => false,
                ];
            }
        }
        return self::jsonResponse(200, [
            'checkedAt' => gmdate(DATE_ATOM),
            'checks' => $results,
            'metrics' => 'CloudWatch metrics are not connected to this portal.',
        ]);
    }

    private static function projectOverview(array $claims): array
    {
        return [
            'student' => 'Alan Fleming',
            'signedInAs' => $claims['email'] ?? 'Professor',
            'accountId' => '856551316572',
            'region' => 'us-east-1',
            'projects' => [
                [
                    'name' => 'Be-Fierce.com',
                    'description' => 'Public website and NFL Predictor application.',
                    'status' => 'Existing site; professor portal uses a separate origin.',
                ],
                [
                    'name' => 'Keytouch.me',
                    'description' => 'Public Keytouch Cards application.',
                    'status' => 'Existing application; no customer or payment data is exposed here.',
                ],
                [
                    'name' => 'Windows Server 2022 lab',
                    'description' => 'Separate PHP-on-IIS learning project.',
                    'status' => 'Existing lab; not used as the portal hosting origin.',
                ],
                [
                    'name' => 'AWS platform',
                    'description' => 'Terraform modules and GitHub deployment workflows.',
                    'status' => 'Source review only; Terraform state and plans are excluded.',
                ],
            ],
            'infrastructure' => [
                'services' => ['API Gateway', 'AWS Lambda', 'Amazon Cognito', 'CloudWatch', 'Route 53'],
                'access' => 'The portal runtime has no AWS resource-read permissions.',
            ],
            'academicEvidence' => [
                'The portal presents repository source and verified site availability only.',
                'No grades, course requirements, or unverified milestones are represented.',
            ],
        ];
    }

    private static function isProfessor(array $claims): bool
    {
        if (($claims['email_verified'] ?? false) !== true && ($claims['email_verified'] ?? '') !== 'true') {
            return false;
        }
        $groups = $claims['cognito:groups'] ?? [];
        if (is_string($groups)) {
            $decoded = json_decode($groups, true);
            $groups = is_array($decoded) ? $decoded : explode(',', $groups);
        }
        return is_array($groups) && in_array('ShastaCollege-Professors', $groups, true);
    }

    private static function configValue(string $name): string
    {
        $value = getenv($name);
        if (!is_string($value) || $value === '') {
            throw new RuntimeException('Required portal configuration is missing.');
        }
        return $value;
    }

    private static function validateSourceIndex(array $index): array
    {
        $ids = [];
        foreach ($index as $source) {
            if (!is_array($source)
                || !is_string($source['id'] ?? null)
                || preg_match('/\A[a-z0-9][a-z0-9-]{0,79}\z/', $source['id']) !== 1
                || !is_string($source['repository'] ?? null)
                || !isset(self::SOURCE_REPOSITORIES[$source['repository']])
                || !is_string($source['project'] ?? null)
                || !is_string($source['path'] ?? null)
                || !is_string($source['language'] ?? null)
                || !is_string($source['revision'] ?? null)
                || preg_match('/\A[0-9a-f]{40}\z/', $source['revision']) !== 1
                || !is_string($source['sha256'] ?? null)
                || preg_match('/\A[0-9a-f]{64}\z/', $source['sha256']) !== 1
            ) {
                throw new RuntimeException('Academic source index contains an invalid entry.');
            }
            $segments = explode('/', $source['path']);
            if ($source['path'] === ''
                || str_starts_with($source['path'], '/')
                || str_contains($source['path'], '\\')
                || in_array('.', $segments, true)
                || in_array('..', $segments, true)
                || isset($ids[$source['id']])
            ) {
                throw new RuntimeException('Academic source index contains an unsafe path or duplicate id.');
            }
            $ids[$source['id']] = true;
        }
        return $index;
    }

    private static function fetchUrl(string $url, int $maxBytes): array
    {
        $context = stream_context_create([
            'http' => [
                'method' => 'GET',
                'timeout' => 5,
                'ignore_errors' => true,
                'follow_location' => 0,
                'max_redirects' => 0,
                'header' => "User-Agent: academic-review-portal\r\nAccept: text/plain\r\n",
            ],
            'ssl' => [
                'verify_peer' => true,
                'verify_peer_name' => true,
            ],
        ]);
        $stream = fopen($url, 'rb', false, $context);
        if ($stream === false) {
            throw new RuntimeException('Remote source is unavailable.');
        }
        $status = 0;
        foreach ($http_response_header ?? [] as $header) {
            if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $header, $match) === 1) {
                $status = (int) $match[1];
            }
        }
        $body = '';
        while (!feof($stream) && strlen($body) <= $maxBytes) {
            $chunk = fread($stream, min(65536, $maxBytes + 1 - strlen($body)));
            if ($chunk === false) {
                fclose($stream);
                throw new RuntimeException('Remote source could not be read.');
            }
            $body .= $chunk;
        }
        fclose($stream);
        return ['status' => $status, 'body' => $body];
    }

    private static function jsonResponse(int $status, array $value): array
    {
        return self::response(
            $status,
            'application/json; charset=utf-8',
            json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES),
        );
    }

    private static function response(int $status, string $contentType, string $body): array
    {
        return [
            'status' => $status,
            'headers' => [
                'Content-Type' => $contentType,
                'Cache-Control' => 'no-store',
                'Content-Security-Policy' => "default-src 'self'; connect-src 'self' https://*.auth.us-east-1.amazoncognito.com; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
                'Referrer-Policy' => 'no-referrer',
                'X-Content-Type-Options' => 'nosniff',
                'X-Frame-Options' => 'DENY',
                'Permissions-Policy' => 'camera=(), microphone=(), geolocation=()',
                'Strict-Transport-Security' => 'max-age=31536000; includeSubDomains',
            ],
            'body' => $body,
        ];
    }
}
