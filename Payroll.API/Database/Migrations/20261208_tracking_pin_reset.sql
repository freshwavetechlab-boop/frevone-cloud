CREATE TABLE IF NOT EXISTS recruitment_tracking_pin_resets (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,
 TokenHash CHAR(64) NOT NULL,
 ClientId INT NOT NULL,
 PostingId BIGINT NOT NULL,
 ApplicationId BIGINT NULL,
 ExternalSubjectId BIGINT NULL,
 EmailHash CHAR(64) NOT NULL,
 IpHash CHAR(64) NOT NULL,
 CodeHash CHAR(64) NOT NULL,
 AttemptCount INT NOT NULL DEFAULT 0,
 ExpiresAtUtc DATETIME(6) NOT NULL,
 ConsumedAtUtc DATETIME(6) NULL,
 CreatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
 UNIQUE KEY UX_tracking_pin_reset_token (TokenHash),
 INDEX IX_tracking_pin_reset_email (EmailHash,CreatedAtUtc),
 INDEX IX_tracking_pin_reset_ip (IpHash,CreatedAtUtc),
 INDEX IX_tracking_pin_reset_subject (ExternalSubjectId,ConsumedAtUtc)
);
