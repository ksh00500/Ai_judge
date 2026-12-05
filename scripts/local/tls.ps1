$ErrorActionPreference = 'Stop'
$rsa = [System.Security.Cryptography.RSA]::Create(2048)
$certificate = $null
try {
  $algorithm = [System.Security.Cryptography.HashAlgorithmName]::SHA256
  $padding = [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
  $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost', $rsa, $algorithm, $padding)
  $names = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
  $names.AddDnsName('localhost')
  $names.AddIpAddress([Net.IPAddress]::Loopback)
  $request.CertificateExtensions.Add($names.Build())
  $now = [DateTimeOffset]::UtcNow
  $certificate = $request.CreateSelfSigned($now.AddMinutes(-1), $now.AddHours(12))
  $passphrase = [Guid]::NewGuid().ToString('N')
  $format = [System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx
  @{
    pfx = [Convert]::ToBase64String($certificate.Export($format, $passphrase))
    passphrase = $passphrase
    ca = $certificate.ExportCertificatePem()
  } | ConvertTo-Json -Compress
} finally {
  if ($certificate) { $certificate.Dispose() }
  $rsa.Dispose()
}
