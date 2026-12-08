<?php
error_reporting(0);
ini_set('display_errors', '0');

$nodePort = 5055;
$runnerScript = __DIR__ . '/run.sh';

function getTargetHosts(): array {
    $httpHost = $_SERVER['HTTP_HOST'] ?? '';
    $isLocal = strpos($httpHost, 'localhost') !== false || strpos($httpHost, '127.0.0.1') !== false;
    if ($isLocal) {
        return ['127.0.0.1'];
    }
    // Hostinger CloudLinux CageFS isolates 127.0.0.1 between web workers and background Node services
    return ['145.79.25.57', '127.0.0.1'];
}

function forwardToNode(int $nodePort): array {
    $uri = $_SERVER['REQUEST_URI'] ?? '/';
    $hosts = getTargetHosts();
    $lastResult = ['response' => false, 'error' => 'No host reachable', 'headerSize' => 0, 'httpCode' => 502];

    foreach ($hosts as $host) {
        $url = 'http://' . $host . ':' . $nodePort . $uri;

        $ch = curl_init();
        curl_setopt($ch, CURLOPT_URL, $url);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_HEADER, true);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 2);
        curl_setopt($ch, CURLOPT_TIMEOUT, 35);
        curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $_SERVER['REQUEST_METHOD']);

        $headers = [];
        if (function_exists('getallheaders')) {
            foreach (getallheaders() as $name => $value) {
                $nameLower = strtolower($name);
                if (
                    $nameLower !== 'host' &&
                    $nameLower !== 'content-type' &&
                    $nameLower !== 'content-length'
                ) {
                    $headers[] = $name . ': ' . $value;
                }
            }
        }

        $remoteIp = $_SERVER['REMOTE_ADDR'] ?? '';
        if (!empty($remoteIp)) {
            $headers[] = 'X-Forwarded-For: ' . $remoteIp;
            $headers[] = 'X-Real-IP: ' . $remoteIp;
        }
        $proto = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
        $headers[] = 'X-Forwarded-Proto: ' . $proto;

        $contentType = $_SERVER['CONTENT_TYPE'] ?? $_SERVER['HTTP_CONTENT_TYPE'] ?? '';

        if (strpos($contentType, 'multipart/form-data') !== false) {
            $postData = $_POST;
            foreach ($_FILES as $key => $file) {
                if ($file['error'] === UPLOAD_ERR_OK && !empty($file['tmp_name'])) {
                    $postData[$key] = new CURLFile(
                        $file['tmp_name'],
                        $file['type'],
                        $file['name']
                    );
                }
            }
            curl_setopt($ch, CURLOPT_POSTFIELDS, $postData);
        } else {
            if (!empty($contentType)) {
                $headers[] = 'Content-Type: ' . $contentType;
            }
            $body = file_get_contents('php://input');
            if ($body !== false && $body !== '') {
                curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
            }
        }

        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);

        $response = curl_exec($ch);
        $error = curl_error($ch);
        $headerSize = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        $lastResult = [
            'response' => $response,
            'error' => $error,
            'headerSize' => $headerSize,
            'httpCode' => $httpCode,
        ];

        if ($response !== false && $response !== '') {
            return $lastResult;
        }
    }

    return $lastResult;
}

function isExecEnabled(): bool {
    $disabled = array_map('trim', explode(',', (string)ini_get('disable_functions')));
    return function_exists('exec') && !in_array('exec', $disabled, true);
}

$result = forwardToNode($nodePort);

if ($result['response'] === false || $result['response'] === '') {
    if (file_exists($runnerScript) && isExecEnabled()) {
        exec('bash ' . escapeshellarg($runnerScript) . ' > /dev/null 2>&1 &');
        usleep(1500000);
        $result = forwardToNode($nodePort);
    }
}

if ($result['response'] === false || $result['response'] === '') {
    http_response_code(502);
    header('Content-Type: application/json');
    echo json_encode(['error' => 'Duo backend is starting. Please retry in a moment.']);
    exit;
}

if (!empty($result['httpCode'])) {
    http_response_code((int)$result['httpCode']);
}

$headerStr = substr($result['response'], 0, (int)$result['headerSize']);
$bodyStr = substr($result['response'], (int)$result['headerSize']);

$headerLines = explode("\r\n", $headerStr);
foreach ($headerLines as $h) {
    if (
        $h !== '' &&
        !preg_match('/^Transfer-Encoding:/i', $h) &&
        !preg_match('/^HTTP\//i', $h) &&
        !preg_match('/^Connection:/i', $h)
    ) {
        header($h, false);
    }
}

echo $bodyStr;
