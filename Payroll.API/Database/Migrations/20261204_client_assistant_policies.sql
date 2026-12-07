-- Optional pre-provisioning. An explicit administrator policy save also creates
-- this table; reads and normal API startup do not change the database schema.
CREATE TABLE IF NOT EXISTS client_assistant_policies (
    ClientId INT NOT NULL PRIMARY KEY,
    AgenticModeEnabled BOOLEAN NOT NULL DEFAULT TRUE,
    PipelineAgentEnabled BOOLEAN NOT NULL DEFAULT TRUE,
    UpdatedByUserId INT NOT NULL,
    UpdatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT FK_client_assistant_policies_client FOREIGN KEY (ClientId) REFERENCES clients(Id)
);
