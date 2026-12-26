export const suspendedSchema = `
CREATE TABLE IF NOT EXISTS suspended_members(network TEXT REFERENCES networks ON DELETE CASCADE,person TEXT REFERENCES persons ON DELETE CASCADE,role TEXT REFERENCES roles ON DELETE CASCADE,PRIMARY KEY(network,person));
CREATE TRIGGER IF NOT EXISTS resumed AFTER INSERT ON members BEGIN
 DELETE FROM suspended_members WHERE network=new.network AND person=new.person;
END;`;
