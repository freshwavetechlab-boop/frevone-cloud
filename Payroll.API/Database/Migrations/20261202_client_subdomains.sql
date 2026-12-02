-- Additive tenant-host mapping. Existing clients remain unassigned until a
-- subdomain is explicitly configured in Settings > Clients.
SET @client_subdomain_column_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name='clients' AND column_name='Subdomain'
);
SET @client_subdomain_column_sql = IF(@client_subdomain_column_exists=0,
    'ALTER TABLE clients ADD COLUMN Subdomain VARCHAR(63) NULL AFTER Address', 'SELECT 1');
PREPARE client_subdomain_column_stmt FROM @client_subdomain_column_sql;
EXECUTE client_subdomain_column_stmt;
DEALLOCATE PREPARE client_subdomain_column_stmt;

SET @client_subdomain_index_exists = (
    SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema=DATABASE() AND table_name='clients' AND index_name='UX_Clients_Subdomain'
);
SET @client_subdomain_index_sql = IF(@client_subdomain_index_exists=0,
    'CREATE UNIQUE INDEX UX_Clients_Subdomain ON clients (Subdomain)', 'SELECT 1');
PREPARE client_subdomain_index_stmt FROM @client_subdomain_index_sql;
EXECUTE client_subdomain_index_stmt;
DEALLOCATE PREPARE client_subdomain_index_stmt;
